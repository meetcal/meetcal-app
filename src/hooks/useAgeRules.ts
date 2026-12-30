import { useAuth, useUser } from '@clerk/expo';
import * as Effect from 'effect/Effect';
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { useAccountObservation } from '@/hooks/useAccountObservation';
import { useIsUnder13 } from '@/hooks/useKnownAge';
import { useLatestRun } from '@/hooks/useLatestRun';
import { useRetryOnReconnect } from '@/hooks/useRetryOnReconnect';
import { accountAgeSynced, queueRefreshIfReporting } from '@/lib/account-age';
import { ageChecked } from '@/lib/age-check';
import { pushFollowsAge } from '@/lib/age-push';
import { isMaestroE2E } from '@/lib/e2e';
import { deviceAgeExpired, deviceAgeGroup, deviceAgeSettled, onKnownAgeChange, signedInAccountIs } from '@/lib/known-age';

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
  const { ownerId, resolved, readOnly, online, signedOut } = useAccountObservation(userId, isLoaded, 'age');
  const identityKnown = resolved && (ownerId !== null || signedOut || (isLoaded && (!readOnly || online === true)));

  const checkIfDue = useEffectEvent(() => {
    if (!isCheckDue.current && !deviceAgeExpired()) return;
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
    if (isUnder13 || identityKnown) runPush(pushFollowsAge(ownerId));
  }, [identityKnown, ownerId, isUnder13, runPush]);

  const syncNow = () => {
    if (ownerId === null) return;
    runSync(accountAgeSynced(userId && isLoaded ? { userId, getToken: () => getToken() } : { userId: ownerId }));
  };
  const sync = useEffectEvent(syncNow);
  const refresh = () => {
    if (!queueRefreshIfReporting()) syncNow();
  };
  const refreshOnReturn = useEffectEvent(refresh);

  useEffect(() => {
    if (!identityKnown) return;
    signedInAccountIs(ownerId);
    sync();
    return stopSync;
  }, [identityKnown, ownerId, isLoaded, userId, deviceGroup, stopSync]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      checkIfDue();
      refreshOnReturn();
    });
    return () => subscription.remove();
  }, []);

  useRetryOnReconnect(userId !== null, refresh, { jitter: false });
}
