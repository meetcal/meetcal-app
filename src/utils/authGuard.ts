import type { ToastOptions } from '@/lib/toast';

export interface AuthGuardOptions {
  feature: string;
  message?: string;
  returnPath?: string;
}

export interface AuthGuardInputs {
  userId: string | null;
  isLoaded: boolean;
  cachedIsSignedIn: boolean | null;
  hasNetwork: boolean | null;
  isCacheResolved: boolean;
}

export function canUseCachedSignIn(isLoaded: boolean, hasNetwork: boolean | null): boolean {
  return !isLoaded || hasNetwork === false;
}

export function resolveAuthState({
  userId,
  isLoaded,
  cachedIsSignedIn,
  hasNetwork,
  isCacheResolved,
}: AuthGuardInputs): boolean | null {
  if (!isCacheResolved) return null;
  if (userId) return true;
  if (cachedIsSignedIn === true && canUseCachedSignIn(isLoaded, hasNetwork)) return true;
  if (!isLoaded || hasNetwork === null) return null;
  return false;
}

export type AuthPendingReason = 'offline' | 'loading';

export function authPendingReason(hasNetwork: boolean | null): AuthPendingReason {
  return hasNetwork === false ? 'offline' : 'loading';
}

const AUTH_PENDING_TOASTS: Record<AuthPendingReason, ToastOptions> = {
  offline: { type: 'info', message: "You're offline. Connect to the internet to sign in." },
  loading: { type: 'info', message: 'Still checking your sign-in. Try again in a moment.' },
};

export function authPendingToast(reason: AuthPendingReason): ToastOptions {
  return AUTH_PENDING_TOASTS[reason];
}

export { isInternalRoutePath } from '@/utils/deepLinks';

export type AuthRouteTarget = 'loading' | 'app' | 'auth';

export interface AuthRouteInputs {
  isOffline: boolean;
  isCacheLoading: boolean;
  hasError: boolean;
  isClerkLoaded: boolean;
  isSignedIn: boolean | undefined;
  cachedIsSignedIn: boolean | null;
}

export function resolveAuthRouteTarget({
  isOffline,
  isCacheLoading,
  hasError,
  isClerkLoaded,
  isSignedIn,
  cachedIsSignedIn,
}: AuthRouteInputs): AuthRouteTarget {
  if (isOffline && !isCacheLoading) {
    return cachedIsSignedIn === true ? 'app' : 'auth';
  }

  if (!isClerkLoaded || isCacheLoading) return 'loading';
  if (hasError) return 'auth';

  return isSignedIn ? 'app' : 'auth';
}
