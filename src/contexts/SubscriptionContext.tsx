import { useAuth } from '@clerk/expo';
import * as Effect from 'effect/Effect';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import Purchases, { type CustomerInfo } from 'react-native-purchases';
import { OneSignal } from 'react-native-onesignal';

import { createRequiredContext } from '@/contexts/createRequiredContext';
import { useIsUnder13 } from '@/hooks/useKnownAge';
import type { ConfirmedEntitlement } from '@/lib/confirmed-entitlement';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { bugsReported } from '@/lib/effects';
import { devLog } from '@/lib/logger';
import { membershipTagged } from '@/lib/membership-tags';
import { watchNetworkStatus } from '@/lib/networkUtils';
import { storeUserId, type StoreEntitlement } from '@/lib/store-entitlement';
import { planStored, storedStatus } from '@/lib/subscription-cache';
import { subscriptionChecked } from '@/lib/subscription-check';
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
  recheckSubscription: () => void;
  confirmedEntitlement: ConfirmedEntitlement | null;
};

const INITIAL_REFRESH_DELAY_MS = 8000;

const runCheck = (check: Effect.Effect<void>) => {
  Effect.runFork(check.pipe(bugsReported('Error following the subscription:')));
};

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
  const beginAnswer = () => {
    generationRef.current += 1;
    return generationRef.current;
  };
  const publish = useCallback((generation: number, next: SubscriptionStatus): boolean => {
    if (generation !== generationRef.current) return false;
    setStatus(next);
    setIsLoading(false);
    return true;
  }, []);

  const taggedPlanRef = useRef<StorePlan | null>(null);
  useEffect(() => {
    const retryMembershipTagSync = () => {
      if (taggedPlanRef.current) Effect.runFork(membershipTagged(taggedPlanRef.current));
    };
    OneSignal.User.addEventListener('change', retryMembershipTagSync);
    return () => {
      OneSignal.User.removeEventListener('change', retryMembershipTagSync);
    };
  }, []);

  const [storeInTurn] = useState(createWriteChain);
  const publishEntitlement = (generation: number, { plan, confirmation }: StoreEntitlement) =>
    Effect.gen(function* () {
      if (!publish(generation, confirmedStatus(plan))) return;
      devLog('Subscription answer from the store:', plan);

      setConfirmedEntitlement(confirmation);

      taggedPlanRef.current = plan;
      yield* Effect.forkDetach(membershipTagged(plan), { startImmediately: true });

      yield* inTurn(
        storeInTurn,
        Effect.suspend(() =>
          generation === generationRef.current ? planStored(plan, confirmation?.appUserId ?? null) : Effect.void,
        ),
      );
    });

  const checkSubscriptionStatus = useEffectEvent(({ inBackground } = { inBackground: false }): Effect.Effect<void> => {
    const generation = beginAnswer();
    if (!inBackground) setIsLoading(true);
    return subscriptionChecked({
      account: accountRef.current,
      isCurrent: () => generation === generationRef.current,
      confirmed: confirmedEntitlement,
      shownMeanwhile: inBackground && !isLoading ? status : null,
      publishEntitlement: (entitlement) => publishEntitlement(generation, entitlement),
      publish: (next) => publish(generation, next),
    });
  });

  const followAccount = useEffectEvent((previous: string | null | undefined, account: string | null) =>
    Effect.gen(function* () {
      if (previous === undefined && account !== null && (yield* storeUserId) === account) return;
      publish(beginAnswer(), UNKNOWN_SUBSCRIPTION);
      setConfirmedEntitlement(null);
      yield* checkSubscriptionStatus();
    }),
  );
  useEffect(() => {
    const previous = accountRef.current;
    if (loadedAccount === undefined || loadedAccount === previous) return;
    accountRef.current = loadedAccount;
    runCheck(followAccount(previous, loadedAccount));
  }, [loadedAccount]);

  useEffect(() => {
    const showingStored = Effect.runFork(
      Effect.gen(function* () {
        const generation = generationRef.current;
        const stored = yield* storedStatus(accountRef.current);
        const isSuperseded = generation !== generationRef.current;
        if (stored.kind === 'unknown' && !isSuperseded) {
          runCheck(checkSubscriptionStatus());
          return;
        }
        publish(generation, stored);
        yield* Effect.sleep(INITIAL_REFRESH_DELAY_MS);
        runCheck(checkSubscriptionStatus({ inBackground: true }));
      }).pipe(bugsReported('Error showing the stored subscription:')),
    );
    return () => showingStored.interruptUnsafe();
  }, [publish]);

  useEffect(() => {
    const listener = (info: CustomerInfo) =>
      runCheck(checkSubscriptionStatus({ inBackground: !isSubscribedPlan(planFromCustomerInfo(info)) }));
    Purchases.addCustomerInfoUpdateListener(listener);
    return () => {
      Purchases.removeCustomerInfoUpdateListener(listener);
    };
  }, []);

  const refreshUnsettledSubscription = useEffectEvent(() => {
    const isSettled = status.kind === 'known' && !status.stale;
    if (!isLoading && !isSettled) runCheck(checkSubscriptionStatus());
  });
  useEffect(
    () =>
      watchNetworkStatus((isConnected) => {
        if (isConnected) refreshUnsettledSubscription();
      }),
    [],
  );

  const [recheckRequest, setRecheckRequest] = useState(0);
  useEffect(() => {
    if (recheckRequest === 0) return;
    runCheck(checkSubscriptionStatus());
  }, [recheckRequest]);
  const recheckSubscription = useCallback(() => {
    setIsLoading(true);
    setRecheckRequest((count) => count + 1);
  }, []);

  const under13 = useIsUnder13();
  const effective = under13 ? confirmedStatus('free') : status;
  const loading = !under13 && isLoading;
  const known = effective.kind === 'known' && (effective.isSubscribed || !loading);
  const isSubscribed = known ? effective.isSubscribed : null;
  const subscriptionType = known ? effective.plan : 'unknown';
  const entitlement = under13 ? null : confirmedEntitlement;
  const value = useMemo<SubscriptionContextType>(
    () => ({
      isSubscribed,
      subscriptionType,
      isLoading: loading,
      recheckSubscription,
      confirmedEntitlement: entitlement,
    }),
    [isSubscribed, subscriptionType, loading, recheckSubscription, entitlement],
  );

  return (
    <SubscriptionContextProvider value={value}>
      {children}
    </SubscriptionContextProvider>
  );
}
