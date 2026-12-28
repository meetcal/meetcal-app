import { useAuth, useUser } from '@clerk/expo';
import * as Effect from 'effect/Effect';
import { router } from 'expo-router';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { useLatestRun } from '@/hooks/useLatestRun';
import { useRetryOnReconnect } from '@/hooks/useRetryOnReconnect';
import { bugsAsFailures } from '@/lib/effects';
import { failureToasted } from '@/lib/failure-toast';
import { agreementKnownDue, agreementStillDue, policiesAgreed } from '@/lib/policy-acceptance';
import { paywallRouteFor, policyAgreementKnown } from '@/lib/premium-intent';

const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 5 * 60_000;

function openPaywallHeldFor(userId: string, isDue: boolean): void {
  const intent = policyAgreementKnown(userId, isDue);
  if (intent) router.push(paywallRouteFor(intent));
}

export function usePolicyAgreement(): { isDue: boolean; agree: () => void } {
  const { getToken } = useAuth();
  const { user } = useUser();
  const [dueFor, setDueFor] = useState<string | null>(null);
  const { run, stop } = useLatestRun();
  const userId = user?.id ?? null;
  const accountCreatedAt = user?.createdAt?.getTime() ?? null;
  const isDue = userId !== null && dueFor === userId;
  const currentUserId = useRef(userId);
  currentUserId.current = userId;
  const isAsking = useRef(isDue);
  isAsking.current = isDue;

  const checkNow = () => {
    if (userId === null || accountCreatedAt === null) return;
    const known = (due: boolean) => {
      setDueFor(due ? userId : null);
      openPaywallHeldFor(userId, due);
    };
    const askedUntilKnown = (retryIn: number): Effect.Effect<void> =>
      agreementStillDue({ userId, accountCreatedAt, getToken: () => getToken() }).pipe(
        Effect.flatMap((due) => {
          if (due !== null) return Effect.sync(() => known(due));
          return Effect.sync(() => {
            if (!isAsking.current) openPaywallHeldFor(userId, false);
          }).pipe(Effect.andThen(Effect.delay(askedUntilKnown(Math.min(retryIn * 2, LONGEST_RETRY_MS)), retryIn)));
        }),
      );
    run(
      agreementKnownDue(userId).pipe(
        Effect.map((due) => {
          if (due) known(true);
        }),
        Effect.andThen(askedUntilKnown(FIRST_RETRY_MS)),
      ),
    );
  };
  const check = useEffectEvent(checkNow);

  useEffect(() => {
    check();
    return stop;
  }, [userId, accountCreatedAt, stop]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => subscription.remove();
  }, []);

  useRetryOnReconnect(userId !== null, checkNow);

  const agree = () => {
    if (userId === null) return;
    const isCurrent = () => currentUserId.current === userId;
    Effect.runFork(
      policiesAgreed({ userId, getToken: () => getToken() }, Date.now(), isCurrent).pipe(
        Effect.andThen(Effect.sync(() => {
          if (!isCurrent()) return;
          setDueFor(null);
          openPaywallHeldFor(userId, false);
          checkNow();
        })),
        bugsAsFailures,
        Effect.catch(failureToasted('Error saving the agreement:', "Couldn't save your agreement. Please try again.")),
      ),
    );
  };

  return { isDue, agree };
}
