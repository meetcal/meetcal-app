import React from "react";
import { StyleSheet } from "react-native";
import Animated, { createAnimatedComponent, useAnimatedProps, useAnimatedStyle } from "react-native-reanimated";
import Svg, { Circle, Path } from "react-native-svg";
import { PosterArt, SlideText } from "@/components/wrapped/SlideText";
import { useReveal } from "@/components/wrapped/useReveal";
import { WrappedPalette as ink } from "@/constants/Palette";
import { formatRate } from "@/lib/athlete-result-display";
import { accuracyTier } from "@/lib/wrapped-slide-copy";
import type { WrappedStats } from "@/types/wrapped";

const Dial = createAnimatedComponent(Circle);
const RADIUS = 132;
const LAP = 2 * Math.PI * RADIUS;

export function ConsistencySlide({ stats, animate }: { stats: WrappedStats; animate: boolean }) {
  const rate = stats.makePercentage;
  const sweep = useReveal(animate, 1500);
  const face = useAnimatedStyle(() => ({ transform: [{ scale: 0.82 + 0.18 * sweep.value }] }));
  const arc = useAnimatedProps(() => ({ strokeDashoffset: LAP * (1 - (sweep.value * (rate ?? 0)) / 100) }));
  return (
    <>
      <SlideText
        size={54}
        color={ink.midnight}
      >
        Make Rate
      </SlideText>
      <SlideText
        size={22}
        color={ink.midnight}
      >
        {`${stats.attemptsTaken} recorded ${stats.attemptsTaken === 1 ? "attempt" : "attempts"}`}
      </SlideText>
      <PosterArt>
        <Animated.View style={[StyleSheet.absoluteFill, face]}>
          <Svg
            width="100%"
            height="100%"
            viewBox="0 0 360 360"
          >
            <Circle
              cx="180"
              cy="190"
              r="154"
              fill={ink.midnight}
            />
            <Circle
              cx="180"
              cy="180"
              r="155"
              fill={ink.paper}
              stroke={ink.midnight}
              strokeWidth="5"
            />
            <Circle
              cx="180"
              cy="180"
              r={RADIUS}
              fill="none"
              stroke={ink.peach}
              strokeWidth="30"
            />
            {rate !== null && rate > 0 && (
              <Dial
                cx="180"
                cy="180"
                r={RADIUS}
                rotation={-90}
                origin="180,180"
                fill="none"
                stroke={ink.blue}
                strokeWidth="30"
                strokeDasharray={[LAP, LAP]}
                animatedProps={arc}
              />
            )}
            {Array.from({ length: 40 }, (_, i) => (
              <Path
                key={i}
                d={i % 5 ? "M180 67v6" : "M180 67v15"}
                strokeWidth="3"
                stroke={ink.midnight}
                rotation={i * 9}
                origin="180,180"
              />
            ))}
            <Path
              d="M166 10h28l-14 32z"
              fill={ink.midnight}
            />
          </Svg>
        </Animated.View>
        <SlideText
          color={ink.midnight}
          size={47}
        >
          {formatRate(rate)}
        </SlideText>
        <SlideText color={ink.blue}>{accuracyTier(rate)}</SlideText>
      </PosterArt>
      <SlideText
        color={ink.midnight}
        size={36}
      >
        {`${stats.consecutiveMakes} in a row`}
      </SlideText>
      <SlideText
        color={ink.midnight}
        numberOfLines={2}
      >
        Your longest run of successful lifts.
      </SlideText>
    </>
  );
}
