import { useAuth } from '@clerk/expo';
import { useEffect, useRef, useState } from 'react';

import { useSubscription } from '@/contexts/SubscriptionContext';
import { prefetchAccessPass, setAccessPassSource } from '@/lib/api/premium-queries';
import { forgetStoredAccessPass, loadAccessPass, storedAccessPassFor } from '@/lib/access-pass';
import { getCachedAuthState } from '@/lib/authCache';

function clerkLoaded() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export function useServerDataAccess(): void {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const { isSubscribed, isLoading: isSubscriptionLoading } = useSubscription();
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const loadedRef = useRef(clerkLoaded());
  const [authHint, setAuthHint] = useState<{ isSignedIn: boolean; userId?: string } | null>(null);

  useEffect(() => {
    if (isLoaded) {
      loadedRef.current.resolve();
      return;
    }
    let cancelled = false;
    void getCachedAuthState()
      .then((state) => {
        if (!cancelled) setAuthHint(state);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isLoaded]);

  const hintUserId = authHint?.isSignedIn && authHint.userId ? authHint.userId : null;
  const passUserId = isLoaded ? (isSignedIn === true ? userId ?? null : null) : hintUserId;
  const holdsPass = isSubscribed === true && passUserId !== null;
  const signedOut = isLoaded && isSignedIn !== true;
  const hintedSignedOut = !isLoaded && authHint?.isSignedIn === false;
  const mayYetSubscribe = isSubscribed === true || (isSubscribed === null && isSubscriptionLoading);
  const sourceMayYetArrive = !holdsPass && mayYetSubscribe && !signedOut && !hintedSignedOut;
  const notSubscribed = isSubscribed === false && !isSubscriptionLoading;
  useEffect(() => {
    if (!signedOut && !notSubscribed) return;
    forgetStoredAccessPass().catch((error: unknown) => {
      console.warn('[access-pass] Could not forget the stored pass', error);
    });
  }, [signedOut, notSubscribed]);

  useEffect(() => {
    if (sourceMayYetArrive) return;
    if (!holdsPass || passUserId === null) {
      setAccessPassSource(null);
      return;
    }
    setAccessPassSource(
      () => loadAccessPass(() => getTokenRef.current()),
      loadedRef.current.promise,
      storedAccessPassFor(passUserId),
    );
    prefetchAccessPass();
    return () => setAccessPassSource(null);
  }, [holdsPass, passUserId, sourceMayYetArrive]);
}
