import { useUser } from '@clerk/expo';
import { useRouter } from 'expo-router';
import { useCallback } from 'react';
import { Alert } from 'react-native';
import { useAccountObservation } from '@/hooks/useAccountObservation';
import { isMaestroE2E } from '@/lib/e2e';
import { retryPendingAccountChecks } from '@/lib/networkUtils';
import { showToast } from '@/lib/toast';
import {
  authPendingReason,
  authPendingToast,
  resolveAuthState,
  type AuthGuardOptions,
} from '@/utils/authGuard';

export function useAuthGuard() {
  const { user, isLoaded } = useUser();
  const userId = user?.id ?? null;
  const router = useRouter();
  const { resolved, hint, readOnly, online } = useAccountObservation(userId, isLoaded, 'guard');
  const hasNetwork = readOnly && online !== true ? null : online;
  const authState = resolveAuthState({
    userId,
    isLoaded,
    cachedIsSignedIn: readOnly ? null : hint?.isSignedIn ?? null,
    hasNetwork,
    isCacheResolved: resolved,
  });

  const notifyAuthPending = useCallback(() => {
    if (isLoaded && hasNetwork === null) retryPendingAccountChecks();
    showToast(authPendingToast(authPendingReason(hasNetwork)));
  }, [hasNetwork, isLoaded]);

  const requireAuth = useCallback((options: AuthGuardOptions): boolean => {
    if (isMaestroE2E()) {
      return true;
    }

    if (authState === true) return true;
    if (authState === null) {
      notifyAuthPending();
      return false;
    }

    const defaultMessage = 'You need to sign in to use this feature.';

    Alert.alert(
      'Sign In Required',
      options.message || defaultMessage,
      [
        {
          text: 'Cancel',
          style: 'cancel',
        },
        {
          text: 'Sign In',
          onPress: () => {
            router.push({
              pathname: '/(auth)/sign-in',
              params: {
                from: options.returnPath || '/(tabs)',
                feature: options.feature,
              },
            });
          },
        },
      ]
    );

    return false;
  }, [authState, notifyAuthPending, router]);

  return {
    requireAuth,
    isAuthenticated: authState === true,
    authState,
    readAuthState: authState ?? (isLoaded && resolved ? hint?.isSignedIn === true : null),
    notifyAuthPending,
    isLoaded,
  };
}
