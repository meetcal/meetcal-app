import { useAuth } from '@clerk/expo';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import Purchases, { type CustomerInfo } from 'react-native-purchases';
import { OneSignal } from 'react-native-onesignal';

import { createRequiredContext } from '@/contexts/createRequiredContext';
import type { ConfirmedEntitlement } from '@/lib/confirmed-entitlement';
import { devLog } from '@/lib/logger';
import { watchNetworkStatus } from '@/lib/networkUtils';
import { canReadEntitlement, currentAppUserId, readEntitlement, type StoreEntitlement } from '@/lib/store-entitlement';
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
  const { isLoaded, userId } = useAuth();
  const loadedAccount = isLoaded ? userId : undefined;
  const accountRef = useRef(loadedAccount);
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

      taggedPlanRef.current = plan;
      void syncOneSignalMembershipTags(plan);

      cacheWriteRef.current = cacheWriteRef.current.then(async () => {
        if (generation === generationRef.current) await storePlan(plan, confirmation?.appUserId ?? null);
      });
      await cacheWriteRef.current;
    },
    [publish],
  );

  const checkSubscriptionStatus = useEffectEvent(async ({ inBackground } = { inBackground: false }) => {
    const generation = beginAnswer();
    const account = accountRef.current;
    if (!inBackground) setIsLoading(true);
    try {
      if (await canReadEntitlement()) {
        if (generation !== generationRef.current) return;
        await publishEntitlement(generation, await readEntitlement(account, () => generation === generationRef.current));
        return;
      }
      devLog('No network available, using the stored subscription');
    } catch (error) {
      if (generation !== generationRef.current) return;
      console.error('Failed to check subscription status:', error);
    }
    const isConfirmedFree = confirmedEntitlement?.isSubscribed === false && confirmedEntitlement.appUserId === (await currentAppUserId());
    publish(generation, inBackground && !isLoading && isConfirmedFree ? status : await readStoredStatus(account));
  });

  const followAccount = useEffectEvent(async (previous: string | null | undefined, account: string | null) => {
    if (previous === undefined && account !== null && (await currentAppUserId()) === account) return;
    publish(beginAnswer(), UNKNOWN_SUBSCRIPTION);
    setConfirmedEntitlement(null);
    await checkSubscriptionStatus();
  });
  useEffect(() => {
    const previous = accountRef.current;
    if (loadedAccount === undefined || loadedAccount === previous) return;
    accountRef.current = loadedAccount;
    void followAccount(previous, loadedAccount);
  }, [loadedAccount]);

  useEffect(() => {
    let refreshTimeout: ReturnType<typeof setTimeout> | undefined;
    let isCancelled = false;

    const showStoredThenCheck = async () => {
      const generation = generationRef.current;
      const stored = await readStoredStatus(accountRef.current);
      if (isCancelled) return;
      const isSuperseded = generation !== generationRef.current;
      if (stored.kind === 'unknown' && !isSuperseded) {
        await checkSubscriptionStatus();
        return;
      }
      publish(generation, stored);
      refreshTimeout = setTimeout(() => void checkSubscriptionStatus({ inBackground: true }), INITIAL_REFRESH_DELAY_MS);
    };

    void showStoredThenCheck();

    return () => {
      isCancelled = true;
      clearTimeout(refreshTimeout);
    };
  }, [publish]);

  useEffect(() => {
    const listener = (info: CustomerInfo) =>
      void checkSubscriptionStatus({ inBackground: !isSubscribedPlan(planFromCustomerInfo(info)) });
    Purchases.addCustomerInfoUpdateListener(listener);
    return () => {
      Purchases.removeCustomerInfoUpdateListener(listener);
    };
  }, []);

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
    setIsLoading(true);
    setRecheckRequest((count) => count + 1);
  }, []);

  const restorePurchases = useCallback(async (): Promise<boolean> => {
    const generation = beginAnswer();
    setIsLoading(true);
    try {
      const appUserId = await currentAppUserId();
      const plan = planFromCustomerInfo(await Purchases.restorePurchases());
      if (!appUserId || appUserId !== await currentAppUserId()) {
        publish(generation, UNKNOWN_SUBSCRIPTION);
        return false;
      }
      const isSubscribed = isSubscribedPlan(plan);
      await publishEntitlement(generation, { plan, confirmation: { appUserId, isSubscribed } });
      return isSubscribed;
    } catch (error) {
      console.error('Failed to restore purchases:', error);
      publish(generation, await readStoredStatus(accountRef.current));
      return false;
    }
  }, [beginAnswer, publish, publishEntitlement]);

  const known = status.kind === 'known' && (status.isSubscribed || !isLoading);
  const isSubscribed = known ? status.isSubscribed : null;
  const subscriptionType = known ? status.plan : 'unknown';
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
