import React from "react";
import { View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { PosterArt, SlideText } from "@/components/wrapped/SlideText";
import { Barbell } from "@/components/wrapped/slides/TitleSlide";
import { useReveal } from "@/components/wrapped/useReveal";
import { WrappedPalette as ink } from "@/constants/Palette";
import type { WrappedYear } from "@/hooks/useWrappedSearch";
import { formatReferenceKg } from "@/lib/reference-values";

function Lift({
  label,
  weight,
  ratio,
  color,
  animate,
  delay,
}: {
  label: string;
  weight: number;
  ratio: number;
  color: string;
  animate: boolean;
  delay: number;
}) {
  const rise = useReveal(animate, 1050, delay);
  const motion = useAnimatedStyle(() => ({ transform: [{ translateY: `${(1 - rise.value) * 75}%` }] }));
  return (
    <View style={{ flex: 1, maxWidth: 260, height: "100%", overflow: "hidden", justifyContent: "flex-end" }}>
      <Animated.View style={[{ height: `${42 + 58 * ratio}%`, justifyContent: "flex-end" }, motion]}>
        <SlideText
          size={36}
          style={{ textAlign: "center" }}
        >
          {formatReferenceKg(weight)}
        </SlideText>
        <SlideText
          size={17}
          color={color}
          style={{ textAlign: "center", marginBottom: 8 }}
        >
          {label}
        </SlideText>
        <Svg
          width="100%"
          height="22%"
          viewBox="0 0 360 114"
        >
          <Barbell />
        </Svg>
        <View style={{ flex: 1, marginHorizontal: 14, backgroundColor: color }}>
          <Svg
            width="100%"
            height="100%"
            viewBox="0 0 100 160"
            preserveAspectRatio="none"
          >
            <Path
              d="M78 0H100V160H78Z"
              fill={ink.midnight}
              opacity={0.2}
            />
            <Path
              d="M0 0H100L78 14H0Z"
              fill={ink.paper}
              opacity={0.5}
            />
            <Path
              d="M14 160V72L39 40L64 72V160L39 130Z"
              fill={ink.midnight}
              opacity={0.16}
            />
          </Svg>
        </View>
      </Animated.View>
    </View>
  );
}

export function YearBestsSlide({ stats, yearSearched, animate }: WrappedYear & { animate: boolean }) {
  const lifts = [
    { label: "Snatch", weight: stats.bestSnatch, color: ink.pool },
    { label: "Clean & Jerk", weight: stats.bestCleanJerk, color: ink.peach },
  ].filter(({ weight }) => weight > 0);
  const totalOnly = lifts.length === 0;
  if (totalOnly) lifts.push({ label: "Meet Total", weight: stats.bestTotal, color: ink.pool });
  const max = Math.max(...lifts.map(({ weight }) => weight), 1);
  return (
    <>
      <SlideText size={43}>{`BEST OF ${yearSearched}`}</SlideText>
      <PosterArt
        style={{ flexDirection: "row", marginHorizontal: 0, marginVertical: 22, borderBottomWidth: 4, borderColor: ink.paper }}
      >
        {lifts.map((lift, index) => (
          <Lift
            key={lift.label}
            {...lift}
            ratio={lift.weight / max}
            animate={animate}
            delay={index * 260}
          />
        ))}
      </PosterArt>
      <SlideText size={24}>{totalOnly ? "Top Meet" : "Best Meet Total"}</SlideText>
      <SlideText
        size={totalOnly ? 32 : 73}
        numberOfLines={totalOnly ? 3 : 1}
        color={ink.gold}
      >
        {totalOnly ? stats.topMeet : stats.bestTotal ? formatReferenceKg(stats.bestTotal) : "No total recorded"}
      </SlideText>
    </>
  );
}
