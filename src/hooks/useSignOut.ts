import { useClerk } from '@clerk/expo';
import * as Effect from 'effect/Effect';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';

import { minorReportBeforeSignOut } from '@/lib/account-age';
import { authCacheCleared } from '@/lib/authCache';
import { bugsAsFailures } from '@/lib/effects';
import { failureToasted } from '@/lib/failure-toast';
import { signedOutThenHintForgotten } from '@/lib/profile-actions';

export function useSignOut(): { signOutNow: () => void; isSigningOut: boolean } {
  const { signOut } = useClerk();
  const router = useRouter();
  const [isSigningOut, setIsSigningOut] = useState(false);
  const isInFlight = useRef(false);

  const signOutNow = () => {
    if (isInFlight.current) return;
    isInFlight.current = true;
    setIsSigningOut(true);
    Effect.runFork(
      minorReportBeforeSignOut.pipe(
        Effect.andThen(signedOutThenHintForgotten(signOut, authCacheCleared)),
        Effect.andThen(Effect.sync(() => router.dismissTo('/(tabs)/(index)'))),
        bugsAsFailures,
        Effect.catch(failureToasted('Error signing out:', 'Failed to sign out. Please try again.')),
        Effect.ensuring(Effect.sync(() => {
          isInFlight.current = false;
          setIsSigningOut(false);
        })),
      ),
    );
  };

  return { signOutNow, isSigningOut };
}
