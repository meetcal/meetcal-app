import { IconSymbol } from '@/components/ui/IconSymbol';
import { useSelectedMeet } from '@/contexts/SelectedMeetContext';
import { WindowInsetsProvider } from '@/contexts/WindowInsetsContext';
import { useIsOffline } from '@/hooks/useIsOffline';
import { lastSyncedAt } from '@/lib/database/meet-data-reads';
import { bugsAsFailures } from '@/lib/effects';
import { offlineBannerText } from '@/utils/offlineBanner';
import * as Effect from 'effect/Effect';
import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Palette } from '@/constants/Palette';

const BANNER_MIN_DELAY_MS = 8000;
const BANNER_VERTICAL_PADDING = 4;

export function OfflineFrame({ children }: { children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  const bannerText = useBannerText();
  const isBannerShown = bannerText !== null;
  const screenInsets = useMemo(
    () => (isBannerShown ? { ...insets, top: 0 } : insets),
    [insets, isBannerShown],
  );

  return (
    <View style={styles.frame}>
      {isBannerShown && (
        <View
          testID="offline-banner"
          style={[
            styles.banner,
            { paddingTop: Math.max(insets.top, BANNER_VERTICAL_PADDING), paddingLeft: insets.left + 16, paddingRight: insets.right + 16 },
          ]}
        >
          <IconSymbol name="wifi.slash" size={16} color={Palette.white} />
          <Text style={styles.text}>{bannerText}</Text>
        </View>
      )}
      <WindowInsetsProvider value={insets}>
        <SafeAreaInsetsContext.Provider value={screenInsets}>
          <View style={styles.frame}>{children}</View>
        </SafeAreaInsetsContext.Provider>
      </WindowInsetsProvider>
    </View>
  );
}

function useBannerText(): string | null {
  const { selectedMeet } = useSelectedMeet();
  const { isOffline } = useIsOffline();
  const [meetSyncedAt, setMeetSyncedAt] = useState<number | null>(null);
  const [minDelayPassed, setMinDelayPassed] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setMinDelayPassed(true), BANNER_MIN_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!isOffline || !selectedMeet) {
      setMeetSyncedAt(null);
      return;
    }
    const reading = Effect.runFork(
      lastSyncedAt(selectedMeet).pipe(
        bugsAsFailures,
        Effect.catch(() => Effect.succeed(null)),
        Effect.map(setMeetSyncedAt),
      ),
    );
    return () => reading.interruptUnsafe();
  }, [isOffline, selectedMeet]);

  return isOffline && minDelayPassed ? offlineBannerText(meetSyncedAt, Date.now()) : null;
}

const styles = StyleSheet.create({
  frame: {
    flex: 1,
  },
  banner: {
    backgroundColor: Palette.systemOrange,
    paddingBottom: BANNER_VERTICAL_PADDING,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  text: {
    fontSize: 13,
    fontWeight: '600',
    color: Palette.white,
    flexShrink: 1,
  },
});
