import React from "react";
import { StyleSheet, View } from "react-native";
import { SlideText } from "@/components/wrapped/SlideText";
import { wrappedStyles } from "@/components/wrapped/wrapped-styles";
import { BlackAlpha, Palette, WhiteAlpha } from "@/constants/Palette";
import { attemptIdentity } from "@/lib/wrapped-slide-copy";
import type { WrappedStats } from "@/types/wrapped";

export function FavoriteAttemptSlide({ stats }: { stats: WrappedStats }) {
  const identity = attemptIdentity(stats.favoriteAttempt);

  return (
    <View style={wrappedStyles.slideInner}>
      <SlideText style={wrappedStyles.slideTopLabel}>YOUR IDENTITY</SlideText>
      <View style={styles.attemptCenter}>
        <SlideText style={styles.attemptOrdinal}>{stats.favoriteAttempt}</SlideText>
        <SlideText style={styles.attemptLabel}>ATTEMPT</SlideText>
        <View style={styles.attemptDivider} />
        <SlideText style={styles.attemptTitle}>
          {identity.title}
        </SlideText>
        <View style={styles.attemptDescCard}>
          <SlideText style={styles.attemptDescription}>
            {identity.description}
          </SlideText>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  attemptCenter: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  attemptOrdinal: {
    fontSize: 96,
    fontWeight: "900",
    color: Palette.white,
    lineHeight: 96,
  },
  attemptLabel: {
    fontSize: 28,
    fontWeight: "800",
    color: WhiteAlpha[70],
    letterSpacing: 8,
    marginBottom: 16,
  },
  attemptDivider: {
    width: 48,
    height: 3,
    backgroundColor: WhiteAlpha[30],
    borderRadius: 2,
    marginVertical: 20,
  },
  attemptTitle: {
    fontSize: 32,
    fontWeight: "900",
    color: Palette.white,
    letterSpacing: 4,
    marginBottom: 24,
  },
  attemptDescCard: {
    backgroundColor: BlackAlpha[25],
    borderRadius: 20,
    paddingHorizontal: 28,
    paddingVertical: 20,
  },
  attemptDescription: {
    fontSize: 16,
    fontWeight: "500",
    color: WhiteAlpha[80],
    textAlign: "center",
    lineHeight: 24,
  },
});
