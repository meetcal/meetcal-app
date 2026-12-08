import { IconSymbol } from '@/components/ui/IconSymbol';
import { useSelectedMeet } from '@/contexts/SelectedMeetContext';
import { getLastSyncTime } from '@/lib/database/offline-store-index';
import { isNetworkAvailable, subscribeToNetworkChanges } from '@/lib/networkUtils';
import { offlineBannerText } from '@/utils/offlineBanner';
import React, { useEffect, useState } from 'react';
import { Animated, StyleSheet, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Palette } from '@/constants/Palette';

const BANNER_MIN_DELAY_MS = 8000;

export function OfflineIndicator() {
  const insets = useSafeAreaInsets();
  const { selectedMeet } = useSelectedMeet();
  const [isOffline, setIsOffline] = useState(false);
  const [meetSyncedAt, setMeetSyncedAt] = useState<number | null>(null);
  const [slideAnim] = useState(new Animated.Value(-100));
  const [hasCheckedNetwork, setHasCheckedNetwork] = useState(false);
  const [minDelayPassed, setMinDelayPassed] = useState(false);

  useEffect(() => {
    let mounted = true;
    let receivedNetworkEvent = false;

    isNetworkAvailable()
      .then((hasNetwork) => {
        if (!mounted) return;
        if (!receivedNetworkEvent) setIsOffline(!hasNetwork);
        setHasCheckedNetwork(true);
      })
      .catch(() => {
        if (!mounted) return;
        if (!receivedNetworkEvent) setIsOffline(false);
        setHasCheckedNetwork(true);
      });

    const unsubscribe = subscribeToNetworkChanges((isConnected) => {
      receivedNetworkEvent = true;
      if (!mounted) return;
      setIsOffline(!isConnected);
      setHasCheckedNetwork(true);
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setMinDelayPassed(true), BANNER_MIN_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!isOffline || !selectedMeet) {
      setMeetSyncedAt(null);
      return;
    }
    let cancelled = false;
    getLastSyncTime(selectedMeet)
      .then((syncedAt) => {
        if (!cancelled) setMeetSyncedAt(syncedAt);
      })
      .catch(() => {
        if (!cancelled) setMeetSyncedAt(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isOffline, selectedMeet]);

  useEffect(() => {
    if (isOffline) {
      Animated.spring(slideAnim, {
        toValue: 0,
        useNativeDriver: true,
        tension: 65,
        friction: 11,
      }).start();
    } else {
      Animated.timing(slideAnim, {
        toValue: -100,
        duration: 300,
        useNativeDriver: true,
      }).start();
    }
  }, [isOffline, slideAnim]);

  const colors = {
    background: Palette.systemOrange,
    text: Palette.white,
  };

  if (!hasCheckedNetwork || !minDelayPassed) {
    return null;
  }

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.container,
        {
          backgroundColor: colors.background,
          transform: [{ translateY: slideAnim }],
          paddingTop: insets.top - 10,
          left: insets.left,
          right: insets.right,
        },
      ]}
    >
      <IconSymbol name="wifi.slash" size={16} color={colors.text} />
      <Text style={[styles.text, { color: colors.text }]}>
        {isOffline ? offlineBannerText(meetSyncedAt, Date.now()) : null}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingBottom: 2,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    zIndex: 1000,
    elevation: 1000,
  },
  text: {
    fontSize: 13,
    fontWeight: '600',
  },
});
