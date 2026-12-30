import { useAuth, useUser } from '@clerk/expo';
import * as Effect from 'effect/Effect';
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { useIsUnder13 } from '@/hooks/useKnownAge';
import { useLatestRun } from '@/hooks/useLatestRun';
import { useRetryOnReconnect } from '@/hooks/useRetryOnReconnect';
import { accountAgeSynced } from '@/lib/account-age';
import { ageChecked } from '@/lib/age-check';
import { pushFollowsAge } from '@/lib/age-push';
import { isMaestroE2E } from '@/lib/e2e';
import { deviceAgeGroup, deviceAgeSettled, onKnownAgeChange, signedInAccountIs } from '@/lib/known-age';

const ageCheckedOnDevice = Effect.suspend(() => (isMaestroE2E() ? Effect.sync(deviceAgeSettled).pipe(Effect.as(true)) : ageChecked));

export function useAgeRules(): void {
  const { isLoaded, user } = useUser();
  const { getToken } = useAuth();
  const { run: runSync, stop: stopSync } = useLatestRun();
  const { run: runPush } = useLatestRun();
  const { run: runCheck, stop: stopCheck } = useLatestRun();
  const isCheckDue = useRef(true);
  const isUnder13 = useIsUnder13();
  const deviceGroup = useSyncExternalStore(onKnownAgeChange, deviceAgeGroup);
  const userId = user?.id ?? null;

  const checkIfDue = useEffectEvent(() => {
    if (!isCheckDue.current) return;
    isCheckDue.current = false;
    runCheck(ageCheckedOnDevice.pipe(Effect.map((isAnswered) => void (isCheckDue.current = !isAnswered))));
  });

  useEffect(() => {
    checkIfDue();
    return () => {
      isCheckDue.current = true;
      stopCheck();
    };
  }, [stopCheck]);

  useEffect(() => {
    if (isLoaded) runPush(pushFollowsAge(userId));
  }, [isLoaded, userId, isUnder13, runPush]);

  const syncNow = () => {
    if (userId === null) return;
    runSync(accountAgeSynced({ userId, getToken: () => getToken() }));
  };
  const sync = useEffectEvent(syncNow);

  useEffect(() => {
    if (!isLoaded) return;
    signedInAccountIs(userId);
    sync();
    return stopSync;
  }, [isLoaded, userId, deviceGroup, stopSync]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      checkIfDue();
      sync();
    });
    return () => subscription.remove();
  }, []);

  useRetryOnReconnect(userId !== null, syncNow);
}
