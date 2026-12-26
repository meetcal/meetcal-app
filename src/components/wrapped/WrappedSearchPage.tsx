import { Stack, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useCallback, useRef } from "react";
import { ActivityIndicator, Keyboard, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useStoryReducedMotion } from "@/components/wrapped/useReveal";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { WrappedNameField } from "@/components/wrapped/WrappedNameField";
import { wrappedStyles } from "@/components/wrapped/wrapped-styles";
import { PlatformLifter } from "@/components/wrapped/slides/TitleSlide";
import { Palette, WhiteAlpha, WrappedPalette } from "@/constants/Palette";
import type { WrappedSearch } from "@/hooks/useWrappedSearch";

const SELECTABLE_YEAR_COUNT = 10;
const YEARS = Array.from({ length: SELECTABLE_YEAR_COUNT }, (_, i) => new Date().getFullYear() - i);

const SEARCH_PAGE_SIDE_PADDING = 28;
const TITLE_MAX_FONT_SCALE = 1.3;

export function WrappedSearchPage({ search }: { search: WrappedSearch }) {
  const router = useRouter();
  const reduced = useStoryReducedMotion();
  const insets = useSafeAreaInsets();
  const { selectedYear, setSelectedYear, loading, isOffline, searchAthlete, closeSuggestions } = search;
  const pageRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const pageOffset = useRef(0);
  const scrollPageBy = useCallback((distance: number) => {
    pageRef.current?.scrollTo({ y: pageOffset.current + distance, animated: !reduced });
  }, [reduced]);

  const leaveSearchField = () => {
    Keyboard.dismiss();
    closeSuggestions();
  };

  return (
    <View style={wrappedStyles.storyContainer}>
      <StatusBar style="light" />
      <Stack.Screen
        options={{
          headerShown: false,
        }}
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
              paddingTop: insets.top + 56,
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
          <View style={styles.searchContent}>
            <Text style={styles.searchPreTitle}>MeetCal Wrapped</Text>
            <Text
              maxFontSizeMultiplier={TITLE_MAX_FONT_SCALE}
              adjustsFontSizeToFit
              numberOfLines={1}
              style={styles.searchTitle}
            >
              Your Year in Lifting
            </Text>
            <View style={styles.cover}>
              <PlatformLifter key={selectedYear} animate={!reduced} />
            </View>
            <Text style={wrappedStyles.inputLabel}>Athlete Name</Text>
            <WrappedNameField search={search} scrollPageBy={scrollPageBy} />

            <Text style={wrappedStyles.inputLabel}>Select Year</Text>
            <View style={styles.yearRow}>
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
                    <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.yearPillText, isSelected && styles.yearPillTextActive]}>{year}</Text>
                  </Pressable>
                );
              })}
            </View>

            <Pressable
              style={({ pressed }) => [styles.unwrapButton, pressed && { opacity: 0.85 }]}
              onPress={searchAthlete}
              disabled={loading || isOffline}
              accessibilityRole="button"
              accessibilityLabel="Unwrap my year"
              accessibilityState={{ busy: loading, disabled: loading || isOffline }}
            >
              {loading ? (
                <ActivityIndicator color={Palette.black} size="small" />
              ) : (
                <Text style={styles.unwrapButtonText}>Unwrap My Year</Text>
              )}
            </Pressable>
          </View>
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
    fontSize: 19,
    fontWeight: "700",
    color: WrappedPalette.pool,
    marginBottom: 4,
  },
  searchTitle: {
    fontSize: 46,
    fontWeight: "900",
    color: WrappedPalette.paper,
    letterSpacing: -2,
  },
  cover: {
    minHeight: 165,
    maxHeight: 360,
    marginVertical: 14,
    flexGrow: 1,
  },
  searchContent: {
    flexGrow: 1,
    alignSelf: "center",
    width: "100%",
    justifyContent: "center",
    maxWidth: 520,
  },
  yearRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    rowGap: 8,
    marginBottom: 22,
  },
  yearPill: {
    width: "18.5%",
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 24,
    backgroundColor: WhiteAlpha[6],
    borderWidth: 1,
    borderColor: WhiteAlpha[10],
  },
  yearPillActive: {
    backgroundColor: WrappedPalette.gold,
    borderColor: WrappedPalette.gold,
  },
  yearPillText: {
    fontSize: 14,
    fontWeight: "600",
    color: WhiteAlpha[90],
  },
  yearPillTextActive: {
    color: Palette.black,
    fontWeight: "800",
  },
  unwrapButton: {
    backgroundColor: WrappedPalette.pool,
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
    color: WrappedPalette.midnight,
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
