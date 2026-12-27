import { useEffect, useState } from 'react';
import { getCachedAuthState } from '@/lib/authCache';
import { useNetworkConfirmationEpoch } from '@/hooks/useRetryOnReconnect';
import { promised } from '@/lib/effects';
import { networkConfirmed } from '@/lib/networkUtils';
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
  const onlineEpoch = useNetworkConfirmationEpoch(!clerkUserId && isClerkLoaded && hasResolvedUser && !isSignedOut);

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
        isClerkLoaded ? promised(networkConfirmed) : Promise.resolve(false),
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
