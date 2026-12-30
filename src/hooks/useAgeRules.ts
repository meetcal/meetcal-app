import { useAuth, useUser } from '@clerk/expo';
import * as Effect from 'effect/Effect';
import { useEffect, useEffectEvent, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { useLatestRun } from '@/hooks/useLatestRun';
import { useRetryOnReconnect } from '@/hooks/useRetryOnReconnect';
import { accountAgeSynced } from '@/lib/account-age';
import { ageChecked } from '@/lib/age-check';
import { pushFollowsAge } from '@/lib/age-push';
import { isMaestroE2E } from '@/lib/e2e';
import { deviceAgeGroup, deviceAgeSettled, onKnownAgeChange, signedInAccountIs } from '@/lib/known-age';

const ageCheckedOnDevice = Effect.suspend(() => (isMaestroE2E() ? Effect.sync(deviceAgeSettled) : ageChecked));

export function useAgeRules(): void {
  const { isLoaded, user } = useUser();
  const { getToken } = useAuth();
  const { run: runSync, stop: stopSync } = useLatestRun();
  const { run: runPush } = useLatestRun();
  const deviceGroup = useSyncExternalStore(onKnownAgeChange, deviceAgeGroup);
  const userId = user?.id ?? null;

  useEffect(() => {
    const checking = Effect.runFork(ageCheckedOnDevice);
    return () => checking.interruptUnsafe();
  }, []);

  useEffect(() => runPush(pushFollowsAge), [deviceGroup, runPush]);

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
      if (state === 'active') sync();
    });
    return () => subscription.remove();
  }, []);

  useRetryOnReconnect(userId !== null, syncNow);
}
