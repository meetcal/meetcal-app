import React from "react";
import { StyleSheet } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import Svg, { G, Path, Rect, Text } from "react-native-svg";
import { PosterArt, SlideText } from "@/components/wrapped/SlideText";
import { useReveal } from "@/components/wrapped/useReveal";
import { WrappedPalette as ink } from "@/constants/Palette";
import { attemptIdentity } from "@/lib/wrapped-slide-copy";
import { ATTEMPT_ORDINALS } from "@/lib/wrapped-stats";
import type { WrappedStats } from "@/types/wrapped";

function Attempt({ index, selected, animate }: { index: number; selected: boolean; animate: boolean }) {
  const fan = useReveal(animate, 950, index * 100);
  const highlight = useReveal(animate && selected, 680, 650);
  const motion = useAnimatedStyle(() => ({
    transform: [
      { translateX: (index - 1) * (fan.value - 1) * 84 },
      { translateY: selected ? -50 * highlight.value : 0 },
      { rotate: `${(index - 1) * 12 * fan.value}deg` },
    ],
  }));
  const face = selected ? ink.midnight : ink.paper;
  const print = selected ? ink.gold : ink.midnight;
  return (
    <Animated.View style={[StyleSheet.absoluteFill, { zIndex: selected ? 2 : 1 }, motion]}>
      <Svg
        width="100%"
        height="100%"
        viewBox="0 0 360 340"
      >
        <G transform={`translate(${119 + (index - 1) * 93} 84)`}>
          <Rect
            x="4"
            y="9"
            width="122"
            height="205"
            rx="12"
            fill={ink.flame}
          />
          <Rect
            width="122"
            height="205"
            rx="12"
            fill={face}
            stroke={ink.midnight}
            strokeWidth="4"
          />
          <Path
            d="M10 43h102M10 161h102"
            stroke={print}
            strokeWidth="3"
            strokeDasharray="6 4"
          />
          <Path
            fill={print}
            d="M17 16h8v14h-8zM29 16h3v14h-3zM36 16h6v14h-6zM46 16h3v14h-3zM53 16h11v14h-11zM68 16h3v14h-3zM75 16h6v14h-6zM85 16h4v14h-4zM93 16h10v14H93z"
          />
          <Text
            x="61"
            y="140"
            textAnchor="middle"
            fontWeight="900"
            fontSize="108"
            fill={print}
          >
            {index + 1}
          </Text>
          <Path
            fill={print}
            d="M60 167l4 9 11 1-8 7 2 10-9-5-9 5 2-10-8-7 11-1z"
          />
        </G>
      </Svg>
    </Animated.View>
  );
}

export function FavoriteAttemptSlide({ stats, animate }: { stats: WrappedStats; animate: boolean }) {
  const identity = attemptIdentity(stats.favoriteAttempt);
  return (
    <>
      <SlideText
        size={22}
        color={ink.midnight}
      >
        Your Lifting Style
      </SlideText>
      <SlideText
        size={55}
        color={ink.midnight}
      >
        {identity.title}
      </SlideText>
      <PosterArt>
        {Object.values(ATTEMPT_ORDINALS).map((ordinal, index) => (
          <Attempt
            key={ordinal}
            index={index}
            selected={ordinal === stats.favoriteAttempt}
            animate={animate}
          />
        ))}
      </PosterArt>
      <SlideText
        color={ink.midnight}
        size={28}
      >
        {`Most Makes: ${stats.favoriteAttempt} Attempt`}
      </SlideText>
      <SlideText
        color={ink.midnight}
        numberOfLines={3}
        style={{ marginTop: 10 }}
      >
        {identity.description}
      </SlideText>
    </>
  );
}
