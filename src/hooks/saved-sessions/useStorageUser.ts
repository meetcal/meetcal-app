import { useEffect, useState } from 'react';
import { getCachedAuthState } from '@/lib/authCache';
import { useNetworkConfirmationEpoch } from '@/hooks/useRetryOnReconnect';
import { promised } from '@/lib/effects';
import { networkObserved } from '@/lib/networkUtils';
import { resolveStorageUserId } from '@/lib/saved-sessions-user';
import { canUseCachedSignIn } from '@/utils/authGuard';

export function useStorageUser(
  clerkUserId: string | undefined,
  isClerkLoaded: boolean,
): {
  storageUserId: string | null;
  hasResolvedUser: boolean;
  isSignedOut: boolean;
  canEdit: boolean;
} {
  const [storageUserId, setStorageUserId] = useState<string | null>(null);
  const [hasResolvedUser, setHasResolvedUser] = useState(false);
  const [connection, setConnection] = useState<boolean | null>(null);
  const isSignedOut = !clerkUserId && isClerkLoaded && connection === true;
  const canEdit = Boolean(clerkUserId) || canUseCachedSignIn(isClerkLoaded, connection);
  const onlineEpoch = useNetworkConfirmationEpoch(!clerkUserId && isClerkLoaded && hasResolvedUser && !isSignedOut, connection);

  useEffect(() => {
    let cancelled = false;

    const resolveUser = async () => {
      if (clerkUserId) {
        if (!cancelled) {
          setStorageUserId(clerkUserId);
          setConnection(null);
          setHasResolvedUser(true);
        }
        return;
      }

      const [cachedAuthState, hasNetwork] = await Promise.all([
        getCachedAuthState().catch(() => null),
        isClerkLoaded ? promised(networkObserved) : Promise.resolve(null),
      ]);
      if (cancelled) return;

      setStorageUserId(
        resolveStorageUserId({
          clerkUserId,
          isClerkLoaded,
          hasNetwork: hasNetwork === true,
          cachedUserId:
            cachedAuthState?.isSignedIn && cachedAuthState.userId
              ? cachedAuthState.userId
              : null,
        }),
      );
      setConnection(hasNetwork);
      setHasResolvedUser(true);
    };

    void resolveUser();
    return () => {
      cancelled = true;
    };
  }, [clerkUserId, isClerkLoaded, onlineEpoch]);

  return { storageUserId, hasResolvedUser, isSignedOut, canEdit };
}
