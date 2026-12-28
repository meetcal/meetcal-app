import { useAuth } from '@clerk/expo';
import * as Effect from 'effect/Effect';
import { useEffect, useEffectEvent } from 'react';
import { AppState } from 'react-native';

import { useRetryOnReconnect } from '@/hooks/useRetryOnReconnect';
import { agreedPoliciesRecorded } from '@/lib/policy-acceptance';

export function useAgreedPolicies(): void {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const signedInUser = isLoaded && isSignedIn === true ? userId : null;

  const recordNow = () => {
    if (signedInUser) Effect.runFork(agreedPoliciesRecorded({ userId: signedInUser, getToken: () => getToken() }));
  };
  const record = useEffectEvent(recordNow);

  useEffect(() => {
    record();
  }, [signedInUser]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') record();
    });
    return () => subscription.remove();
  }, []);

  useRetryOnReconnect(!!signedInUser, recordNow);
}
