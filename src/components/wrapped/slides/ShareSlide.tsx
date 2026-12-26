import React from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { SlideText } from "@/components/wrapped/SlideText";
import { PlatformLifter } from "@/components/wrapped/slides/TitleSlide";
import { useReveal } from "@/components/wrapped/useReveal";
import { wrappedStyles } from "@/components/wrapped/wrapped-styles";
import { WrappedPalette as ink } from "@/constants/Palette";
import type { WrappedYear } from "@/hooks/useWrappedSearch";
import { formatRate } from "@/lib/athlete-result-display";
import { formatReferenceKg, MISSING_REFERENCE_VALUE } from "@/lib/reference-values";
import { formatCounterValue, meetCount } from "@/lib/wrapped-slide-copy";

export function ShareSlide({
  athleteName,
  yearSearched,
  stats,
  animate,
}: WrappedYear & { animate: boolean }) {
  const stamp = useReveal(animate, 980);
  const print = useAnimatedStyle(() => ({
    transform: [{ scale: 0.7 + stamp.value * 0.3 }, { rotate: `${(stamp.value - 1) * 14}deg` }],
  }));
  const rows = [
    [
      ["Snatch", formatReferenceKg(stats.bestSnatch)],
      ["C&J", formatReferenceKg(stats.bestCleanJerk)],
      ["Total", formatReferenceKg(stats.bestTotal)],
      ["Makes", formatRate(stats.makePercentage)],
    ],
    [
      ["Lifted", stats.totalWeightLifted > 0 ? `${formatCounterValue(stats.totalWeightLifted, 0)}kg` : MISSING_REFERENCE_VALUE],
      ["Best Streak", stats.attemptsTaken ? String(stats.consecutiveMakes) : MISSING_REFERENCE_VALUE],
      ["Most Makes", stats.favoriteAttempt],
    ],
  ];
  return (
    <Animated.View style={[styles.frame, print]}>
      <View style={styles.poster}>
        <View style={wrappedStyles.row}>
          <SlideText color={ink.midnight}>MeetCal Wrapped</SlideText>
          <SlideText color={ink.midnight}>{yearSearched}</SlideText>
        </View>
        <SlideText
          color={ink.midnight}
          size={38}
          numberOfLines={2}
        >
          {athleteName}
        </SlideText>
        <View style={{ flex: 1 }}>
          <PlatformLifter animate={false} />
        </View>
        <View style={[wrappedStyles.row, styles.ribbon]}>
          <SlideText
            size={19}
            style={{ flex: 1 }}
          >
            {stats.yearRank}
          </SlideText>
          <SlideText>{meetCount(stats.totalMeets)}</SlideText>
        </View>
        {rows.map((row, index) => {
          const recorded = row.filter(([, value]) => value !== MISSING_REFERENCE_VALUE);
          if (!recorded.length) return null;
          return (
            <View key={index} style={wrappedStyles.row}>
              {recorded.map(([label, value]) => (
                <View key={label} style={{ flex: 1 }}>
                  <SlideText size={14} color={ink.blue}>{label}</SlideText>
                  <SlideText size={24} color={ink.midnight} style={{ fontWeight: "900" }}>{value}</SlideText>
                </View>
              ))}
            </View>
          );
        })}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, width: "100%", maxWidth: 460, alignSelf: "center" },
  poster: { flex: 1, padding: 18, backgroundColor: ink.paper, gap: 8 },
  ribbon: { backgroundColor: ink.blue, marginHorizontal: -18, paddingHorizontal: 18, paddingVertical: 8 },
});
