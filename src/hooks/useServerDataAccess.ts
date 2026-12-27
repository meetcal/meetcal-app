import { useAuth } from '@clerk/expo';
import * as Effect from 'effect/Effect';
import * as Latch from 'effect/Latch';
import { useEffect, useRef, useState } from 'react';

import { useSubscription } from '@/contexts/SubscriptionContext';
import { prefetchAccessPass, setAccessPassSource } from '@/lib/api/premium-queries';
import { accessPassLoaded, storedAccessPassFor, storedAccessPassForgotten } from '@/lib/access-pass';
import { logged } from '@/lib/device-storage';
import { useCachedSignIn } from '@/hooks/useAccountObservation';
import { signedInHintId } from '@/lib/auth-hint';

export function useServerDataAccess(): void {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const { isSubscribed, isLoading: isSubscriptionLoading } = useSubscription();
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const [clerkLoaded] = useState(() => Latch.makeUnsafe());
  const { hint: authHint, signedOut: revoked } = useCachedSignIn(!isLoaded);

  const passUserId = isLoaded ? (isSignedIn === true ? userId ?? null : null) : signedInHintId(authHint);
  const holdsPass = isSubscribed === true && passUserId !== null;
  const signedOut = isLoaded ? isSignedIn !== true : revoked;
  const hintedSignedOut = !isLoaded && authHint?.isSignedIn === false;
  const mayYetSubscribe = isSubscribed === true || (isSubscribed === null && isSubscriptionLoading);
  const sourceMayYetArrive = !holdsPass && mayYetSubscribe && !signedOut && !hintedSignedOut;
  const notSubscribed = isSubscribed === false && !isSubscriptionLoading;
  useEffect(() => {
    if (!signedOut && !notSubscribed) return;
    Effect.runFork(storedAccessPassForgotten.pipe(Effect.catch(logged('[access-pass] Could not forget the stored pass', 'warn'))));
  }, [signedOut, notSubscribed]);

  useEffect(() => {
    if (sourceMayYetArrive) return;
    if (!holdsPass || passUserId === null) {
      setAccessPassSource(null);
      return;
    }
    setAccessPassSource(
      accessPassLoaded(() => getTokenRef.current()),
      clerkLoaded.await,
      storedAccessPassFor(passUserId),
    );
    prefetchAccessPass();
    return () => setAccessPassSource(null);
  }, [clerkLoaded, holdsPass, passUserId, sourceMayYetArrive]);

  useEffect(() => {
    if (isLoaded) clerkLoaded.openUnsafe();
  }, [clerkLoaded, isLoaded]);
}
