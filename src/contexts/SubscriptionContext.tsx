import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import Purchases, { type CustomerInfo } from 'react-native-purchases';
import { OneSignal } from 'react-native-onesignal';

import { createRequiredContext } from '@/contexts/createRequiredContext';
import type { ConfirmedEntitlement } from '@/lib/confirmed-entitlement';
import { devLog, devWarn } from '@/lib/logger';
import { watchNetworkStatus } from '@/lib/networkUtils';
import { canReadEntitlement, readEntitlement, type StoreEntitlement } from '@/lib/store-entitlement';
import { readStoredStatus, storePlan } from '@/lib/subscription-cache';
import {
  confirmedStatus,
  isSubscribedPlan,
  planFromCustomerInfo,
  UNKNOWN_SUBSCRIPTION,
  type Plan,
  type StorePlan,
  type SubscriptionStatus,
} from '@/lib/subscription-status';

type SubscriptionContextType = {
  isSubscribed: boolean | null;
  subscriptionType: Plan;
  isLoading: boolean;
  restorePurchases: () => Promise<boolean>;
  recheckSubscription: () => void;
  confirmedEntitlement: ConfirmedEntitlement | null;
};

const INITIAL_REFRESH_DELAY_MS = 8000;

async function syncOneSignalMembershipTags(plan: StorePlan): Promise<void> {
  try {
    const [oneSignalExternalId, revenueCatAppUserId] = await Promise.all([
      OneSignal.User.getExternalId(),
      Purchases.getAppUserID(),
    ]);
    if (!oneSignalExternalId || oneSignalExternalId !== revenueCatAppUserId) return;

    OneSignal.User.addTags({
      is_paid_member: isSubscribedPlan(plan) ? 'true' : 'false',
      membership_type: plan,
    });
  } catch (error) {
    console.warn('Failed to sync OneSignal membership tags:', error);
  }
}

const [SubscriptionContextProvider, useSubscription] = createRequiredContext<SubscriptionContextType>('Subscription');

export { useSubscription };

export function SubscriptionProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<SubscriptionStatus>(UNKNOWN_SUBSCRIPTION);
  const [isLoading, setIsLoading] = useState(true);
  const [confirmedEntitlement, setConfirmedEntitlement] = useState<ConfirmedEntitlement | null>(null);

  const generationRef = useRef(0);
  const beginAnswer = useCallback(() => {
    generationRef.current += 1;
    return generationRef.current;
  }, []);
  const publish = useCallback((generation: number, next: SubscriptionStatus): boolean => {
    if (generation !== generationRef.current) return false;
    setStatus(next);
    setIsLoading(false);
    return true;
  }, []);

  const confirmationRef = useRef(0);
  const confirmEntitlement = useCallback(async () => {
    confirmationRef.current += 1;
    const confirmation = confirmationRef.current;
    try {
      const answer = await readEntitlement();
      if (confirmation === confirmationRef.current && answer.confirmation) {
        setConfirmedEntitlement(answer.confirmation);
      }
    } catch (error) {
      devWarn('Could not confirm the entitlement for this user', error);
    }
  }, []);

  const taggedPlanRef = useRef<StorePlan | null>(null);
  useEffect(() => {
    const retryMembershipTagSync = () => {
      if (taggedPlanRef.current) void syncOneSignalMembershipTags(taggedPlanRef.current);
    };
    OneSignal.User.addEventListener('change', retryMembershipTagSync);
    return () => {
      OneSignal.User.removeEventListener('change', retryMembershipTagSync);
    };
  }, []);

  const cacheWriteRef = useRef<Promise<void>>(Promise.resolve());
  const publishEntitlement = useCallback(
    async (generation: number, { plan, confirmation }: StoreEntitlement): Promise<void> => {
      if (!publish(generation, confirmedStatus(plan))) return;
      devLog('Subscription answer from the store:', plan);

      setConfirmedEntitlement(confirmation);
      if (confirmation) confirmationRef.current += 1;
      else void confirmEntitlement();

      taggedPlanRef.current = plan;
      void syncOneSignalMembershipTags(plan);

      cacheWriteRef.current = cacheWriteRef.current.then(async () => {
        if (generation === generationRef.current) await storePlan(plan, confirmation?.appUserId ?? null);
      });
      await cacheWriteRef.current;
    },
    [confirmEntitlement, publish],
  );

  const checkSubscriptionStatus = useEffectEvent(async () => {
    const generation = beginAnswer();
    setIsLoading(true);
    try {
      if (await canReadEntitlement()) {
        if (generation !== generationRef.current) return;
        await publishEntitlement(generation, await readEntitlement());
        return;
      }
      devLog('No network available, using the stored subscription');
    } catch (error) {
      if (generation !== generationRef.current) return;
      console.error('Failed to check subscription status:', error);
    }
    publish(generation, await readStoredStatus());
  });

  useEffect(() => {
    let refreshTimeout: ReturnType<typeof setTimeout> | undefined;
    let isCancelled = false;

    const showStoredThenCheck = async () => {
      const generation = generationRef.current;
      const stored = await readStoredStatus();
      if (isCancelled) return;
      const isSuperseded = generation !== generationRef.current;
      if (stored.kind === 'unknown' && !isSuperseded) {
        await checkSubscriptionStatus();
        return;
      }
      publish(generation, stored);
      refreshTimeout = setTimeout(() => void checkSubscriptionStatus(), INITIAL_REFRESH_DELAY_MS);
    };

    void showStoredThenCheck();

    return () => {
      isCancelled = true;
      clearTimeout(refreshTimeout);
    };
  }, [publish]);

  useEffect(() => {
    const listener = (info: CustomerInfo) =>
      void publishEntitlement(beginAnswer(), { plan: planFromCustomerInfo(info), confirmation: null });
    Purchases.addCustomerInfoUpdateListener(listener);
    return () => {
      Purchases.removeCustomerInfoUpdateListener(listener);
    };
  }, [beginAnswer, publishEntitlement]);

  const refreshUnsettledSubscription = useEffectEvent(async () => {
    const isSettled = status.kind === 'known' && !status.stale;
    if (!isLoading && !isSettled) await checkSubscriptionStatus();
  });
  useEffect(
    () =>
      watchNetworkStatus((isConnected) => {
        if (isConnected) void refreshUnsettledSubscription();
      }),
    [],
  );

  const [recheckRequest, setRecheckRequest] = useState(0);
  useEffect(() => {
    if (recheckRequest === 0) return;
    void checkSubscriptionStatus();
  }, [recheckRequest]);
  const recheckSubscription = useCallback(() => {
    setRecheckRequest((count) => count + 1);
  }, []);

  const restorePurchases = useCallback(async (): Promise<boolean> => {
    try {
      const plan = planFromCustomerInfo(await Purchases.restorePurchases());
      await publishEntitlement(beginAnswer(), { plan, confirmation: null });
      return isSubscribedPlan(plan);
    } catch (error) {
      console.error('Failed to restore purchases:', error);
      return false;
    }
  }, [beginAnswer, publishEntitlement]);

  const isSubscribed = status.kind === 'known' ? status.isSubscribed : null;
  const subscriptionType = status.kind === 'known' ? status.plan : 'unknown';
  const value = useMemo<SubscriptionContextType>(
    () => ({
      isSubscribed,
      subscriptionType,
      isLoading,
      restorePurchases,
      recheckSubscription,
      confirmedEntitlement,
    }),
    [isSubscribed, subscriptionType, isLoading, restorePurchases, recheckSubscription, confirmedEntitlement],
  );

  return (
    <SubscriptionContextProvider value={value}>
      {children}
    </SubscriptionContextProvider>
  );
}
