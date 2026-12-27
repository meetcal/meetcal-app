import { useAccountObservation } from '@/hooks/useAccountObservation';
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
  const { hint, online, resolved, readOnly } = useAccountObservation(clerkUserId ?? null, isClerkLoaded, 'storage');
  const storageUserId = resolveStorageUserId({
    clerkUserId,
    isClerkLoaded,
    hasNetwork: online === true,
    cachedUserId: hint?.isSignedIn && hint.userId ? hint.userId : null,
  });
  return {
    storageUserId,
    hasResolvedUser: resolved,
    isSignedOut: !clerkUserId && isClerkLoaded && online === true,
    canEdit: Boolean(clerkUserId) || (!readOnly && canUseCachedSignIn(isClerkLoaded, online)),
  };
}
