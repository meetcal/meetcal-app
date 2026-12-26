import React from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import Svg, { Circle, G, Path, Rect } from "react-native-svg";
import { PosterArt, SlideText } from "@/components/wrapped/SlideText";
import { useReveal } from "@/components/wrapped/useReveal";
import { wrappedStyles } from "@/components/wrapped/wrapped-styles";
import { WrappedPalette as ink } from "@/constants/Palette";
import type { WrappedYear } from "@/hooks/useWrappedSearch";
import { meetCount } from "@/lib/wrapped-slide-copy";

export function Barbell() {
  return (
    <G>
      <Rect
        x="3"
        y="53"
        width="354"
        height="8"
        rx="3"
        fill={ink.midnight}
      />
      <Rect
        x="59"
        y="54"
        width="242"
        height="3"
        fill={ink.paper}
      />
      {[0, 1].map((side) => (
        <G
          key={side}
          transform={side ? "translate(360 0) scale(-1 1)" : undefined}
        >
          <Rect
            x="11"
            y="42"
            width="56"
            height="30"
            rx="4"
            fill={ink.midnight}
          />
          <Rect
            x="17"
            y="24"
            width="13"
            height="66"
            rx="4"
            fill={ink.gold}
          />
          <Rect
            x="30"
            y="14"
            width="19"
            height="86"
            rx="5"
            fill={ink.flame}
          />
          <Rect
            x="46"
            y="14"
            width="16"
            height="86"
            rx="5"
            fill={ink.midnight}
          />
          <Rect
            x="49"
            y="14"
            width="13"
            height="86"
            rx="4"
            fill={ink.flame}
          />
          <Path
            d="M34 21v18 M53 21v18 M21 31v12"
            stroke={ink.paper}
            strokeWidth="3"
          />
        </G>
      ))}
    </G>
  );
}

export function PlatformLifter({ animate }: { animate: boolean }) {
  const drive = useReveal(animate, 1050);
  const lift = useAnimatedStyle(() => ({
    transform: [{ translateY: 65 * (1 - drive.value) }, { scale: 0.8 + drive.value * 0.2 }],
  }));
  const rays = useAnimatedStyle(() => ({ transform: [{ scale: 0.88 }, { rotate: `${drive.value * 32}deg` }] }));
  return (
    <>
      <Animated.View style={[StyleSheet.absoluteFill, rays]}>
        <Svg
          width="100%"
          height="100%"
          viewBox="0 0 360 350"
        >
          <Circle
            cx="180"
            cy="175"
            r="141"
            fill={ink.gold}
          />
          {Array.from({ length: 20 }, (_, i) => (
            <Path
              key={i}
              d="M180 175L165 10L188 22Z"
              rotation={i * 18}
              origin="180,175"
              fill={ink.flame}
            />
          ))}
          <Circle
            cx="180"
            cy="175"
            r="99"
            fill={ink.gold}
          />
        </Svg>
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, lift]}>
        <Svg
          width="100%"
          height="100%"
          viewBox="0 0 360 350"
        >
          <Path
            fill={ink.midnight}
            d="M6 314l295-28 57 22-245 33z"
          />
          <Path
            fill={ink.pool}
            d="M6 314l295-28 44 17-239 29z"
          />
          <G transform="rotate(-4 180 60)">
            <Barbell />
            <Path
              fill={ink.midnight}
              d="M92 52q8-11 18 2l27 48 31 29h29l31-32 20-47q9-10 20 0l-18 61-44 54-47 7-47-58z"
            />
            <Path
              fill={ink.peach}
              d="M96 58l10 1 24 50 24 25-22-10-14-15zM255 59l9-1-19 49-26 29 13-28z"
            />
            <Path
              d="M97 79l21-8m128 1 21 7"
              stroke={ink.paper}
              strokeWidth="9"
            />
          </G>
          <Path
            fill={ink.midnight}
            d="M159 133l-8-28q-4-31 29-29 25 0 23 20l-7 37 14 10-5 51 34 32 43 59-19 9-58-48-30-13-53 15-10 54-21 3-3-75q2-10 23-17l44-22-11-47z"
          />
          <Circle
            cx="151"
            cy="87"
            r="14"
            fill={ink.midnight}
          />
          <Path
            fill={ink.peach}
            d="M163 103l10 3 2-10 20-5 2 15 5 6-6 2-4 9-10 1 2 11-14-4 1-13zM120 221l24-10 14 20-41 10-13 48-10 1 3-54zM227 230l13 5 36 49-10 2-47-41z"
          />
          <Path
            fill={ink.paper}
            d="M145 136l12-11q29 23 45-4l11 8-12 54-44 7zM93 277l21 2-3 23-20 1zM249 273l17-13 15 22-15 13z"
          />
          <Path
            fill={ink.flame}
            d="M150 132l8-6 16 32 30-37 6 8-10 47-41 9zM155 195l45-6 28 21-20 32-33-12-25 11-18-37z"
          />
          <Path
            fill={ink.midnight}
            d="M88 298l23-3 22 9v8l-50 3zM260 293l21-16 22 10 2 6-40 10zM168 200l9 31-20-14z"
          />
          <Path
            fill={ink.paper}
            d="M49 152l6 23 21 6-21 6-6 23-6-23-21-6 21-6zM302 116l4 17 16 4-16 4-4 17-5-17-15-4 15-4z"
          />
        </Svg>
      </Animated.View>
    </>
  );
}

export function TitleSlide({ athleteName, stats, animate }: WrappedYear & { animate: boolean }) {
  return (
    <>
      <SlideText size={36}>Weightlifting</SlideText>
      <SlideText size={78}>Wrapped</SlideText>
      <PosterArt>
        <PlatformLifter animate={animate} />
      </PosterArt>
      <SlideText
        size={42}
        numberOfLines={2}
      >
        {athleteName.toUpperCase()}
      </SlideText>
      <View style={wrappedStyles.row}>
        <SlideText
          size={22}
          color={ink.gold}
          style={{ flex: 1 }}
        >
          {stats.yearRank}
        </SlideText>
        <SlideText>{meetCount(stats.totalMeets)}</SlideText>
      </View>
    </>
  );
}
