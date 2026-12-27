import { useAuth } from '@clerk/expo';
import * as Effect from 'effect/Effect';
import { useEffect, useEffectEvent } from 'react';
import { AppState, Platform } from 'react-native';

import { useSubscription } from '@/contexts/SubscriptionContext';
import { siriTokenSynced } from '@/lib/siri-token';

export function useSiriToken(): void {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const { isSubscribed } = useSubscription();
  const signedInUser = isLoaded && isSignedIn === true ? userId ?? null : null;
  const subscribed = isSubscribed === true;

  const sync = useEffectEvent(() => {
    if (Platform.OS !== 'ios') return;
    Effect.runFork(siriTokenSynced({ isLoaded, userId: signedInUser, subscribed, getClerkToken: () => getToken() }));
  });

  useEffect(() => {
    sync();
  }, [isLoaded, signedInUser, subscribed]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') sync();
    });
    return () => subscription.remove();
  }, []);
}
