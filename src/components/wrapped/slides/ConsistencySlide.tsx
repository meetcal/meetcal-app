import React from "react";
import { StyleSheet, View } from "react-native";
import { AnimatedCounter } from "@/components/wrapped/AnimatedCounter";
import { SlideText } from "@/components/wrapped/SlideText";
import { wrappedStyles } from "@/components/wrapped/wrapped-styles";
import { Palette, WhiteAlpha } from "@/constants/Palette";
import { MISSING_REFERENCE_VALUE } from "@/lib/reference-values";
import { accuracyTier } from "@/lib/wrapped-slide-copy";
import type { WrappedStats } from "@/types/wrapped";

const RING_SIZE = 220;

export function ConsistencySlide({ stats, active }: { stats: WrappedStats; active: boolean }) {
  const percentage = stats.makePercentage;

  return (
    <View style={wrappedStyles.slideInner}>
      <SlideText style={wrappedStyles.slideTopLabel}>CONSISTENCY</SlideText>
      <View style={styles.consistencyCenter}>
        <View style={[styles.ringContainer, { width: RING_SIZE, height: RING_SIZE }]}>
          <View style={styles.ringInner}>
            <View style={styles.ringValueRow}>
              {active && percentage !== null ? (
                <AnimatedCounter
                  value={percentage}
                  decimals={1}
                  delay={500}
                  style={styles.ringPercentage}
                />
              ) : (
                <SlideText style={styles.ringPercentage}>{percentage === null ? MISSING_REFERENCE_VALUE : 0}</SlideText>
              )}
              {percentage === null ? null : <SlideText style={styles.ringPercent}>%</SlideText>}
            </View>
            <SlideText style={styles.ringLabel}>MAKE RATE</SlideText>
          </View>
        </View>

        <View style={styles.consistencyStatsRow}>
          <View style={styles.consistencyStat}>
            {active ? (
              <AnimatedCounter value={stats.consecutiveMakes} delay={800} style={styles.consistencyStatNumber} />
            ) : (
              <SlideText style={styles.consistencyStatNumber}>0</SlideText>
            )}
            <SlideText style={styles.consistencyStatLabel}>
CONSECUTIVE
{"\n"}
MAKES
</SlideText>
          </View>
          <View style={styles.consistencyStatDivider} />
          <View style={styles.consistencyStat}>
            <SlideText style={styles.consistencyStatNumber}>
              {accuracyTier(percentage)}
            </SlideText>
            <SlideText style={styles.consistencyStatLabel}>
ACCURACY
{"\n"}
TIER
</SlideText>
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  consistencyCenter: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: 40,
  },
  ringContainer: {
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 120,
    borderWidth: 10,
    borderColor: WhiteAlpha[10],
  },
  ringInner: {
    alignItems: "center",
    justifyContent: "center",
  },
  ringValueRow: {
    flexDirection: "row",
    alignItems: "baseline",
  },
  ringPercentage: {
    fontSize: 44,
    fontWeight: "900",
    color: Palette.white,
  },
  ringPercent: {
    fontSize: 24,
    fontWeight: "800",
    color: WhiteAlpha[70],
    marginLeft: 2,
  },
  ringLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: WhiteAlpha[50],
    letterSpacing: 3,
    marginTop: 2,
  },
  consistencyStatsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 24,
  },
  consistencyStat: {
    alignItems: "center",
    minWidth: 100,
  },
  consistencyStatNumber: {
    fontSize: 32,
    fontWeight: "900",
    color: Palette.white,
    marginBottom: 4,
  },
  consistencyStatLabel: {
    fontSize: 11,
    fontWeight: "700",
    color: WhiteAlpha[50],
    letterSpacing: 2,
    textAlign: "center",
    lineHeight: 16,
  },
  consistencyStatDivider: {
    width: 1,
    height: 48,
    backgroundColor: WhiteAlpha[20],
  },
});
