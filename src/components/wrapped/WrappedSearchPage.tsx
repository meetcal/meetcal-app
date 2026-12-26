import { LinearGradient } from "expo-linear-gradient";
import { Stack, useRouter } from "expo-router";
import React, { useCallback, useRef } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Animated, { FadeIn, FadeInDown, FadeInUp } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { WrappedNameField } from "@/components/wrapped/WrappedNameField";
import { wrappedStyles } from "@/components/wrapped/wrapped-styles";
import { Palette, WhiteAlpha, WrappedGradients, WrappedPalette } from "@/constants/Palette";
import type { WrappedSearch } from "@/hooks/useWrappedSearch";

const SELECTABLE_YEAR_COUNT = 10;
const YEARS = Array.from(
  { length: SELECTABLE_YEAR_COUNT },
  (_, i) => new Date().getFullYear() - i,
);

const SEARCH_PAGE_SIDE_PADDING = 28;
const TITLE_MAX_FONT_SCALE = 1.3;

export function WrappedSearchPage({ search }: { search: WrappedSearch }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {
    selectedYear,
    setSelectedYear,
    loading,
    isOffline,
    searchAthlete,
    closeSuggestions,
  } = search;
  const pageRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const pageOffset = useRef(0);
  const scrollPageBy = useCallback((distance: number) => {
    pageRef.current?.scrollTo({ y: pageOffset.current + distance });
  }, []);

  const leaveSearchField = () => {
    Keyboard.dismiss();
    closeSuggestions();
  };

  return (
    <View style={wrappedStyles.storyContainer}>
      <Stack.Screen
        options={{
          headerShown: false,
        }}
      />
      <LinearGradient
        colors={WrappedGradients.searchBackground}
        style={StyleSheet.absoluteFill}
        start={{ x: 0, y: 0 }}
        end={{ x: 0.5, y: 1 }}
      />

      <Pressable
        style={[styles.backNavButton, { top: insets.top + 8, left: insets.left + 16 }]}
        onPress={() => router.back()}
        hitSlop={16}
        accessibilityRole="button"
        accessibilityLabel="Back"
      >
        <View style={styles.backNavButtonBg}>
          <IconSymbol name="chevron.left" size={20} color={Palette.white} />
        </View>
      </Pressable>

      <ScrollView
        ref={pageRef}
        style={styles.searchScroll}
        automaticallyAdjustKeyboardInsets
        onScroll={({ nativeEvent }) => {
          pageOffset.current = nativeEvent.contentOffset.y;
        }}
        scrollEventThrottle={16}
        contentContainerStyle={styles.searchScrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <Pressable
          testID="wrapped-page"
          accessible={false}
          focusable={false}
          onPress={leaveSearchField}
          style={[
            styles.searchPage,
            {
              paddingTop: insets.top + 40,
              paddingBottom: insets.bottom + 40,
              paddingLeft: insets.left + SEARCH_PAGE_SIDE_PADDING,
              paddingRight: insets.right + SEARCH_PAGE_SIDE_PADDING,
            },
          ]}
        >
          {isOffline && (
            <View style={styles.offlineBanner}>
              <IconSymbol name="wifi.slash" size={16} color={WhiteAlpha[90]} />
              <Text style={styles.offlineBannerText}>
                This feature requires a connection. Connect to the internet to use Weightlifting Wrapped.
              </Text>
            </View>
          )}
          <Animated.View entering={FadeInDown.duration(600).delay(100)}>
            <Text style={styles.searchPreTitle}>YOUR</Text>
            <Text maxFontSizeMultiplier={TITLE_MAX_FONT_SCALE} style={styles.searchTitle}>
YEAR IN
{"\n"}
LIFTING
</Text>
            <View style={styles.searchTitleAccent} />
          </Animated.View>

          <Animated.View entering={FadeInUp.duration(500).delay(300)} style={styles.searchCard}>
            <Text style={wrappedStyles.inputLabel}>ATHLETE NAME</Text>
            <WrappedNameField search={search} scrollPageBy={scrollPageBy} />

            <Text style={wrappedStyles.inputLabel}>SELECT YEAR</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.yearRow}
              style={styles.yearScroll}
              keyboardShouldPersistTaps="handled"
            >
              {YEARS.map((year) => {
                const isSelected = selectedYear === year;
                return (
                  <Pressable
                    key={year}
                    onPress={() => {
                      leaveSearchField();
                      setSelectedYear(year);
                    }}
                    disabled={loading}
                    style={[styles.yearPill, isSelected && styles.yearPillActive]}
                    accessibilityRole="button"
                    accessibilityLabel={String(year)}
                    accessibilityState={{ selected: isSelected, disabled: loading }}
                  >
                    <Text style={[styles.yearPillText, isSelected && styles.yearPillTextActive]}>
                      {year}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            <Pressable
              style={({ pressed }) => [styles.unwrapButton, pressed && { opacity: 0.85 }]}
              onPress={searchAthlete}
              disabled={loading || isOffline}
              accessibilityRole="button"
              accessibilityLabel="Unwrap my year"
              accessibilityState={{ busy: loading, disabled: loading || isOffline }}
            >
              <LinearGradient
                colors={WrappedGradients.greenButton}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 0 }}
                style={styles.unwrapButtonGradient}
              >
                {loading ? (
                  <ActivityIndicator color={Palette.black} size="small" />
                ) : (
                  <Text style={styles.unwrapButtonText}>UNWRAP MY YEAR</Text>
                )}
              </LinearGradient>
            </Pressable>
          </Animated.View>

          <Animated.View entering={FadeIn.duration(500).delay(600)}>
            <Text style={styles.searchFooter}>
              Discover your year in weightlifting.
{"\n"}
See your stats in a shareable format.
</Text>
          </Animated.View>
        </Pressable>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  backNavButton: {
    position: "absolute",
    left: 16,
    zIndex: 10,
  },
  backNavButtonBg: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: WhiteAlpha[10],
    alignItems: "center",
    justifyContent: "center",
  },
  searchScroll: {
    flex: 1,
  },
  searchScrollContent: {
    flexGrow: 1,
  },
  searchPage: {
    flexGrow: 1,
    justifyContent: "center",
  },
  searchPreTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: WrappedPalette.green,
    letterSpacing: 6,
    marginBottom: 4,
  },
  searchTitle: {
    fontSize: 52,
    fontWeight: "900",
    color: Palette.white,
    lineHeight: 54,
    marginBottom: 12,
  },
  searchTitleAccent: {
    width: 48,
    height: 4,
    backgroundColor: WrappedPalette.green,
    borderRadius: 2,
    marginBottom: 36,
  },
  searchCard: {
    zIndex: 1,
    backgroundColor: WhiteAlpha[7],
    borderRadius: 20,
    padding: 24,
    marginBottom: 32,
    borderWidth: 1,
    borderColor: WhiteAlpha[8],
  },
  yearScroll: {
    marginBottom: 16,
  },
  yearRow: {
    flexDirection: "row",
    gap: 8,
    paddingVertical: 14,
    paddingHorizontal: 4,
  },
  yearPill: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 24,
    backgroundColor: WhiteAlpha[6],
    borderWidth: 1,
    borderColor: WhiteAlpha[10],
  },
  yearPillActive: {
    backgroundColor: WrappedPalette.green,
    borderColor: WrappedPalette.green,
  },
  yearPillText: {
    fontSize: 14,
    fontWeight: "600",
    color: WhiteAlpha[50],
  },
  yearPillTextActive: {
    color: Palette.black,
    fontWeight: "800",
  },
  unwrapButton: {
    borderRadius: 30,
    overflow: "hidden",
  },
  unwrapButtonGradient: {
    paddingVertical: 16,
    paddingHorizontal: 20,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 30,
  },
  unwrapButtonText: {
    fontSize: 16,
    textAlign: "center",
    fontWeight: "900",
    color: Palette.black,
    letterSpacing: 2,
  },
  searchFooter: {
    fontSize: 14,
    color: WhiteAlpha[35],
    textAlign: "center",
    lineHeight: 22,
  },
  offlineBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: WrappedPalette.offlineBannerBackground,
    borderWidth: 1,
    borderColor: WrappedPalette.offlineBannerBorder,
    borderRadius: 12,
    padding: 14,
    marginBottom: 24,
  },
  offlineBannerText: {
    flex: 1,
    fontSize: 14,
    color: WhiteAlpha[95],
    lineHeight: 20,
  },
});
