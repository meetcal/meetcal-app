import { useAccountObservation } from '@/hooks/useAccountObservation';
import { canUseCachedSignIn } from '@/utils/authGuard';

export function useStorageUser(
  clerkUserId: string | undefined,
  isClerkLoaded: boolean,
): {
  storageUserId: string | null;
  hasResolvedUser: boolean;
  isSignedOut: boolean;
  canEdit: boolean;
  stillValid: () => boolean;
} {
  const { hint, ownerId, signedOut, online, resolved, readOnly, stillValid } = useAccountObservation(clerkUserId ?? null, isClerkLoaded, 'storage');
  return {
    storageUserId: ownerId,
    hasResolvedUser: resolved,
    isSignedOut: signedOut || (!clerkUserId && (hint?.isSignedIn === false || (isClerkLoaded && online === true))),
    canEdit: Boolean(clerkUserId) || (!!ownerId && !readOnly && canUseCachedSignIn(isClerkLoaded, online)),
    stillValid,
  };
}
