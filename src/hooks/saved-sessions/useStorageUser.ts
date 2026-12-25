import { useEffect, useState } from 'react';
import { getCachedAuthState } from '@/lib/authCache';
import { isNetworkAvailable, subscribeToNetworkChanges } from '@/lib/networkUtils';
import { resolveStorageUserId } from '@/lib/saved-sessions-user';

export function useStorageUser(
  clerkUserId: string | undefined,
  isClerkLoaded: boolean,
): {
  storageUserId: string | null;
  hasResolvedUser: boolean;
  isSignedOut: boolean;
} {
  const [storageUserId, setStorageUserId] = useState<string | null>(null);
  const [hasResolvedUser, setHasResolvedUser] = useState(false);
  const [isSignedOut, setIsSignedOut] = useState(false);
  const [onlineEpoch, setOnlineEpoch] = useState(0);

  useEffect(() => {
    if (clerkUserId || !isClerkLoaded) return;
    let lastConnected: boolean | null = null;
    return subscribeToNetworkChanges((isConnected) => {
      const previous = lastConnected;
      lastConnected = isConnected;
      if (isConnected && previous === false) setOnlineEpoch((epoch) => epoch + 1);
    });
  }, [clerkUserId, isClerkLoaded]);

  useEffect(() => {
    let cancelled = false;

    const resolveUser = async () => {
      if (clerkUserId) {
        if (!cancelled) {
          setStorageUserId(clerkUserId);
          setIsSignedOut(false);
          setHasResolvedUser(true);
        }
        return;
      }

      const [cachedAuthState, hasNetwork] = await Promise.all([
        getCachedAuthState().catch(() => null),
        isClerkLoaded ? isNetworkAvailable().catch(() => true) : Promise.resolve(false),
      ]);
      if (cancelled) return;

      setStorageUserId(
        resolveStorageUserId({
          clerkUserId,
          isClerkLoaded,
          hasNetwork,
          cachedUserId:
            cachedAuthState?.isSignedIn && cachedAuthState.userId
              ? cachedAuthState.userId
              : null,
        }),
      );
      setIsSignedOut(isClerkLoaded && hasNetwork);
      setHasResolvedUser(true);
    };

    void resolveUser();
    return () => {
      cancelled = true;
    };
  }, [clerkUserId, isClerkLoaded, onlineEpoch]);

  return { storageUserId, hasResolvedUser, isSignedOut };
}
