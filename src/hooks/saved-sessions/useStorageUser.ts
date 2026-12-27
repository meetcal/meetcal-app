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
  const [observed, setObserved] = useState<{ online: boolean | null; epoch: number }>({ online: null, epoch: 0 });
  const isSignedOut = !clerkUserId && isClerkLoaded && observed.online === true;
  const onlineEpoch = useNetworkConfirmationEpoch(!clerkUserId && isClerkLoaded && hasResolvedUser && !isSignedOut, observed.online);
  const connection = observed.epoch === onlineEpoch ? observed.online : null;
  const canEdit = Boolean(clerkUserId) || canUseCachedSignIn(isClerkLoaded, connection);

  useEffect(() => {
    let cancelled = false;

    const resolveUser = async () => {
      if (clerkUserId) {
        if (!cancelled) {
          setStorageUserId(clerkUserId);
          setObserved({ online: null, epoch: onlineEpoch });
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
      setObserved({ online: hasNetwork, epoch: onlineEpoch });
      setHasResolvedUser(true);
    };

    void resolveUser();
    return () => {
      cancelled = true;
    };
  }, [clerkUserId, isClerkLoaded, onlineEpoch]);

  return { storageUserId, hasResolvedUser, isSignedOut, canEdit };
}
