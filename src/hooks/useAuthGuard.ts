import { useUser } from '@clerk/expo';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { useNetworkConfirmationEpoch } from '@/hooks/useRetryOnReconnect';
import { getCachedAuthState, refreshAuthCacheForVerifiedUser } from '@/lib/authCache';
import { isMaestroE2E } from '@/lib/e2e';
import { promised } from '@/lib/effects';
import { networkObserved } from '@/lib/networkUtils';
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
  const [cachedIsSignedIn, setCachedIsSignedIn] = useState<boolean | null>(null);
  const [hasNetwork, setHasNetwork] = useState<boolean | null>(null);
  const [isCacheResolved, setIsCacheResolved] = useState(false);
  const onlineEpoch = useNetworkConfirmationEpoch(isCacheResolved && isLoaded && hasNetwork !== true, hasNetwork);

  useEffect(() => {
    let cancelled = false;

    const network = promised(networkObserved).catch(() => null);
    if (isLoaded) {
      void refreshAuthCacheForVerifiedUser(userId, () => network, () => !cancelled);
    }

    async function loadCachedAuthAndNetwork() {
      const [cachedState, online] = await Promise.all([
        getCachedAuthState().catch(() => null),
        network,
      ]);
      if (cancelled) return;
      setCachedIsSignedIn(cachedState?.isSignedIn ?? null);
      setHasNetwork(online);
      setIsCacheResolved(true);
    }

    void loadCachedAuthAndNetwork();

    return () => {
      cancelled = true;
    };
  }, [userId, isLoaded, onlineEpoch]);

  const authState = resolveAuthState({
    userId,
    isLoaded,
    cachedIsSignedIn,
    hasNetwork,
    isCacheResolved,
  });

  const notifyAuthPending = useCallback(() => {
    showToast(authPendingToast(authPendingReason(hasNetwork)));
  }, [hasNetwork]);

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
    notifyAuthPending,
    isLoaded,
  };
}
