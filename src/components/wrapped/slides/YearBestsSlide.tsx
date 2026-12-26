import React from "react";
import { StyleSheet, View } from "react-native";
import { AnimatedCounter } from "@/components/wrapped/AnimatedCounter";
import { SlideText } from "@/components/wrapped/SlideText";
import { wrappedStyles } from "@/components/wrapped/wrapped-styles";
import { Palette, WhiteAlpha } from "@/constants/Palette";
import type { WrappedStats } from "@/types/wrapped";

export function YearBestsSlide({ stats, year, active }: { stats: WrappedStats; year: number; active: boolean }) {
  return (
    <View style={wrappedStyles.slideInner}>
      <SlideText style={wrappedStyles.slideTopLabel}>{`BEST OF ${year}`}</SlideText>
      <View style={styles.prCenter}>
        <View style={styles.prCard}>
          <SlideText style={styles.prLabel}>SNATCH</SlideText>
          {active ? (
            <AnimatedCounter
              value={stats.bestSnatch} delay={300} suffix="kg"
              style={styles.prValue}
            />
          ) : (
            <SlideText style={styles.prValue}>0kg</SlideText>
          )}
        </View>
        <View style={[styles.prCard, styles.prCardLarge]}>
          <SlideText style={styles.prLabelLarge}>BEST TOTAL</SlideText>
          {active ? (
            <AnimatedCounter
              value={stats.bestTotal} delay={600} suffix="kg"
              style={styles.prValueLarge}
            />
          ) : (
            <SlideText style={styles.prValueLarge}>0kg</SlideText>
          )}
        </View>
        <View style={styles.prCard}>
          <SlideText style={styles.prLabel}>CLEAN & JERK</SlideText>
          {active ? (
            <AnimatedCounter
              value={stats.bestCleanJerk} delay={900} suffix="kg"
              style={styles.prValue}
            />
          ) : (
            <SlideText style={styles.prValue}>0kg</SlideText>
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  prCenter: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    width: "100%",
    gap: 16,
  },
  prCard: {
    backgroundColor: WhiteAlpha[10],
    borderRadius: 20,
    padding: 24,
    width: "100%",
    alignItems: "center",
    borderWidth: 1,
    borderColor: WhiteAlpha[10],
  },
  prCardLarge: {
    backgroundColor: WhiteAlpha[18],
    borderColor: WhiteAlpha[25],
    paddingVertical: 32,
  },
  prLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: WhiteAlpha[50],
    letterSpacing: 3,
    marginBottom: 6,
  },
  prValue: {
    fontSize: 40,
    fontWeight: "900",
    color: Palette.white,
  },
  prLabelLarge: {
    fontSize: 14,
    fontWeight: "700",
    color: WhiteAlpha[60],
    letterSpacing: 3,
    marginBottom: 8,
  },
  prValueLarge: {
    fontSize: 56,
    fontWeight: "900",
    color: Palette.white,
  },
});
