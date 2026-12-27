import { useAuth } from '@clerk/expo';
import * as Effect from 'effect/Effect';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import Purchases, { type CustomerInfo } from 'react-native-purchases';
import { OneSignal } from 'react-native-onesignal';

import { createRequiredContext } from '@/contexts/createRequiredContext';
import type { ConfirmedEntitlement } from '@/lib/confirmed-entitlement';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { promised } from '@/lib/effects';
import { devLog } from '@/lib/logger';
import { membershipTagged } from '@/lib/membership-tags';
import { watchNetworkStatus } from '@/lib/networkUtils';
import { storeUserId, type StoreEntitlement } from '@/lib/store-entitlement';
import { planStored, storedStatus } from '@/lib/subscription-cache';
import { purchasesRestored, subscriptionChecked } from '@/lib/subscription-check';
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
      if (taggedPlanRef.current) void promised(membershipTagged(taggedPlanRef.current));
    };
    OneSignal.User.addEventListener('change', retryMembershipTagSync);
    return () => {
      OneSignal.User.removeEventListener('change', retryMembershipTagSync);
    };
  }, []);

  const [storeInTurn] = useState(createWriteChain);
  const publishEntitlement = useCallback(
    (generation: number, { plan, confirmation }: StoreEntitlement) =>
      Effect.suspend(() => {
        if (!publish(generation, confirmedStatus(plan))) return Effect.void;
        devLog('Subscription answer from the store:', plan);

        setConfirmedEntitlement(confirmation);

        taggedPlanRef.current = plan;
        void promised(membershipTagged(plan));

        return inTurn(
          storeInTurn,
          Effect.suspend(() =>
            generation === generationRef.current ? planStored(plan, confirmation?.appUserId ?? null) : Effect.void,
          ),
        );
      }),
    [publish, storeInTurn],
  );

  const checkSubscriptionStatus = useEffectEvent(({ inBackground } = { inBackground: false }): Promise<void> => {
    const generation = beginAnswer();
    if (!inBackground) setIsLoading(true);
    return promised(
      subscriptionChecked({
        account: accountRef.current,
        isCurrent: () => generation === generationRef.current,
        confirmed: confirmedEntitlement,
        shownMeanwhile: inBackground && !isLoading ? status : null,
        publishEntitlement: (entitlement) => publishEntitlement(generation, entitlement),
        publish: (next) => publish(generation, next),
      }),
    );
  });

  const followAccount = useEffectEvent(async (previous: string | null | undefined, account: string | null) => {
    if (previous === undefined && account !== null && (await promised(storeUserId)) === account) return;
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
      const stored = await promised(storedStatus(accountRef.current));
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

  const restorePurchases = useCallback((): Promise<boolean> => {
    const generation = beginAnswer();
    setIsLoading(true);
    return promised(
      purchasesRestored({
        currentAccount: () => accountRef.current,
        publishEntitlement: (entitlement) => publishEntitlement(generation, entitlement),
        publish: (next) => publish(generation, next),
      }),
    );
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
