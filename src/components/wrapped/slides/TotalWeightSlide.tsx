import React from "react";
import { StyleSheet } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import Svg, { Circle, G, Path, Text } from "react-native-svg";
import { AnimatedCounter } from "@/components/wrapped/AnimatedCounter";
import { PosterArt, SlideText, usePosterLayout } from "@/components/wrapped/SlideText";
import { useReveal } from "@/components/wrapped/useReveal";
import { WrappedPalette as ink } from "@/constants/Palette";
import { formatCounterValue, plateComparison, RED_PLATE_KG } from "@/lib/wrapped-slide-copy";
import type { WrappedStats } from "@/types/wrapped";

function Plate({ animate, depth }: { animate: boolean; depth: number }) {
  const roll = useReveal(animate, 1000, (2 - depth) * 145);
  const motion = useAnimatedStyle(() => ({
    transform: [{ translateX: (roll.value - 1) * 210 }, { rotate: `${(roll.value - 1) * 110}deg` }],
  }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, motion]}>
      <Svg
        viewBox="0 0 360 350"
        width="100%"
        height="100%"
      >
        <G transform={`translate(${216 - 36 * depth} ${205 - 32 * depth}) rotate(-18)`}>
          <Circle
            cy="11"
            r="126"
            fill={ink.midnight}
          />
          <Circle
            r="124"
            fill={ink.flame}
            stroke={ink.midnight}
            strokeWidth="4"
          />
          <Circle
            r="113"
            fill="none"
            stroke={ink.peach}
            strokeWidth="3"
          />
          <Circle
            r="59"
            fill={ink.midnight}
          />
          <Circle
            r="52"
            fill={ink.paper}
          />
          <Circle
            r="26"
            fill={ink.midnight}
          />
          <Circle
            r="16"
            fill={ink.peach}
          />
          <Path
            fill={ink.paper}
            d="M-100 0l12-6 5-12 5 12 12 6-12 6-5 12-5-12zM66 0l12-6 5-12 5 12 12 6-12 6-5 12-5-12z"
          />
          <Text
            y="-70"
            fontWeight="900"
            fontSize="46"
            fill={ink.midnight}
            textAnchor="middle"
          >
            {RED_PLATE_KG}
          </Text>
          <Text
            y="96"
            fontWeight="900"
            fontSize="28"
            fill={ink.midnight}
            textAnchor="middle"
          >
            KG
          </Text>
        </G>
      </Svg>
    </Animated.View>
  );
}

export function TotalWeightSlide({ stats, animate }: { stats: WrappedStats; animate: boolean }) {
  const kg = stats.totalWeightLifted;
  const waiting = usePosterLayout()?.waiting;
  return (
    <>
      <SlideText
        size={31}
        color={ink.midnight}
      >
        Weight Lifted
      </SlideText>
      {animate && !waiting ? (
        <AnimatedCounter
          value={kg}
          duration={1300}
          delay={0}
          suffix="kg"
          style={styles.weight}
        />
      ) : (
        <SlideText style={styles.weight}>{`${formatCounterValue(waiting ? 0 : kg, 0)}kg`}</SlideText>
      )}
      <PosterArt>
        {[2, 1, 0].map((depth) => (
          <Plate
            key={depth}
            depth={depth}
            animate={animate}
          />
        ))}
      </PosterArt>
      <SlideText
        size={29}
        color={ink.midnight}
        numberOfLines={2}
      >
        {plateComparison(kg)}
      </SlideText>
      <SlideText
        color={ink.midnight}
        numberOfLines={2}
        style={{ marginTop: 8 }}
      >
        Only made lifts count toward this weight.
      </SlideText>
    </>
  );
}

const styles = StyleSheet.create({
  weight: { color: ink.midnight, fontSize: 94, fontWeight: "900", letterSpacing: -4 },
});
