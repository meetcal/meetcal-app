import { useUser } from '@clerk/expo';
import * as Effect from 'effect/Effect';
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
  const [observed, setObserved] = useState<boolean | null>(null);
  const [resolvedEpoch, setResolvedEpoch] = useState<number | null>(null);
  const onlineEpoch = useNetworkConfirmationEpoch(isLoaded && observed !== true, observed);
  const hasNetwork = resolvedEpoch === onlineEpoch ? observed : null;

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
      setObserved(online);
      setResolvedEpoch(onlineEpoch);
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
    isCacheResolved: resolvedEpoch !== null,
  });

  const notifyAuthPending = useCallback(() => {
    if (isLoaded && hasNetwork === null) Effect.runFork(networkObserved);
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
    readAuthState: authState ?? (isLoaded && resolvedEpoch !== null ? cachedIsSignedIn === true : null),
    notifyAuthPending,
    isLoaded,
  };
}
