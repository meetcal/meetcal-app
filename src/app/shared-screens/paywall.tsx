import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { Stack, useRouter, useLocalSearchParams } from 'expo-router';
import RevenueCatUI from 'react-native-purchases-ui';
import { useSubscription } from '@/contexts/SubscriptionContext';
import * as Purchases from 'react-native-purchases';
import { useUser } from '@clerk/expo';
import { useScreenHorizontalInsets } from '@/hooks/useScreenInsets';
import { useIsOffline } from '@/hooks/useIsOffline';
import { isInternalRoutePath } from '@/utils/authGuard';
import { DEFAULT_ORIGIN, originRouteParam, returnToOrigin } from '@/utils/returnToOrigin';
import { EmptyState } from '@/components/ui/EmptyState';
import { FallbackHeader } from '@/components/ui/FallbackHeader';
import { useAppColors } from '@/hooks/useAppColors';
import { showToast } from '@/components/ui/Toast';
import { devLog } from '@/lib/logger';
import { hasSubscriptionEntitlement } from '@/lib/premium-intent';
import {
  NOTHING_RESTORED_TOAST,
  paywallErrorCopy,
  paywallExitFor,
  type PaywallEvent,
  type PaywallLoadError,
} from '@/lib/paywall';

interface PaywallScreenProps {
  from?: string;
  feature?: string;
  inline?: boolean;
}

const PAYWALL_TITLE = 'Premium Features';

type OfferingState =
  | { status: 'loading' }
  | { status: 'ready'; offering: Purchases.PurchasesOffering }
  | { status: 'error'; error: Exclude<PaywallLoadError, 'offline'> };

export default function PaywallScreen({
  from: fromProp,
  feature: featureProp,
  inline = false,
}: PaywallScreenProps = {}) {
  const screenInsets = useScreenHorizontalInsets();
  const router = useRouter();
  const colors = useAppColors();
  const params = useLocalSearchParams<{ from?: string; feature?: string }>();
  const from = fromProp ?? params.from;
  const feature = featureProp ?? params.feature;
  const { user, isLoaded } = useUser();
  const userId = user?.id ?? null;
  const { isOffline } = useIsOffline();
  const { recheckSubscription } = useSubscription();
  const [offeringState, setOfferingState] = useState<OfferingState>({ status: 'loading' });
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    if (isLoaded && !userId) {
      devLog('[Paywall] User not authenticated, redirecting to sign-in');
      router.replace({
        pathname: '/(auth)/sign-in',
        params: {
          from: originRouteParam(isInternalRoutePath(from) ? from : '/(tabs)'),
          feature: inline ? 'subscription' : feature || 'subscription',
        },
      });
    }
  }, [isLoaded, userId, router, from, feature, inline]);

  useEffect(() => {
    if (!isLoaded || !userId) {
      return;
    }

    let cancelled = false;
    setOfferingState({ status: 'loading' });

    const getOffering = async () => {
      try {
        const offerings = await Purchases.default.getOfferings();
        if (cancelled) return;
        const current = offerings.current;
        setOfferingState(
          current ? { status: 'ready', offering: current } : { status: 'error', error: 'empty' },
        );
      } catch (e) {
        console.error('Error fetching offerings:', e);
        if (!cancelled) setOfferingState({ status: 'error', error: 'failed' });
      }
    };

    void getOffering();
    return () => {
      cancelled = true;
    };
  }, [isLoaded, userId, loadAttempt]);

  const retry = useCallback(() => {
    if (!isLoaded) {
      showToast({ type: 'info', message: paywallErrorCopy('offline').message });
      return;
    }
    setLoadAttempt((attempt) => attempt + 1);
  }, [isLoaded]);

  const handleEvent = (event: PaywallEvent, customerInfo?: Purchases.CustomerInfo) => {
    const exit = paywallExitFor({
      event,
      inline,
      hasEntitlement: customerInfo ? hasSubscriptionEntitlement(customerInfo) : false,
    });
    if (exit === 'nothing-restored') {
      showToast(NOTHING_RESTORED_TOAST);
      return;
    }
    if (exit === 'stay') {
      recheckSubscription();
      return;
    }

    if (inline) {
      if (router.canGoBack()) router.back();
      else router.replace(DEFAULT_ORIGIN);
      return;
    }
    returnToOrigin(router, from);
  };

  const loadError: PaywallLoadError | null =
    !isLoaded && isOffline
      ? 'offline'
      : offeringState.status === 'error'
        ? isOffline
          ? 'offline'
          : offeringState.error
        : null;

  if (loadError || !isLoaded || !userId || offeringState.status !== 'ready') {
    const copy = loadError ? paywallErrorCopy(loadError) : null;
    return (
      <View
        style={[
          styles.container,
          { backgroundColor: colors.background },
          screenInsets,
        ]}
      >
        <FallbackHeader title={PAYWALL_TITLE} />
        {copy ? (
          <EmptyState
            title={copy.title}
            message={copy.message}
            actionLabel="Try Again"
            onActionPress={retry}
          />
        ) : (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={colors.text} />
          </View>
        )}
      </View>
    );
  }

  return (
    <View style={[styles.container, screenInsets]}>
      <Stack.Screen options={{ headerShown: false }} />
      <RevenueCatUI.Paywall
        options={{
          offering: offeringState.offering,
        }}
        onRestoreCompleted={({ customerInfo }) => handleEvent('restore', customerInfo)}
        onPurchaseCompleted={({ customerInfo }) => handleEvent('purchase', customerInfo)}
        onDismiss={() => handleEvent('dismiss')}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
