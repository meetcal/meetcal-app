import React from "react";
import { View } from "react-native";
import { createAnimatedComponent, useAnimatedProps } from "react-native-reanimated";
import Svg, { Circle, G, Path } from "react-native-svg";
import { PosterArt, SlideText } from "@/components/wrapped/SlideText";
import { useReveal } from "@/components/wrapped/useReveal";
import { wrappedStyles } from "@/components/wrapped/wrapped-styles";
import { WrappedPalette as ink } from "@/constants/Palette";
import type { WrappedYear } from "@/hooks/useWrappedSearch";
import { meetCount } from "@/lib/wrapped-slide-copy";
import { formatImprovement } from "@/lib/wrapped-stats";

const Route = createAnimatedComponent(Path);
const COURSE = "M41 271H254a39 39 0 0 0 0-78H106a39 39 0 0 1 0-78H268";
const LENGTH = 523 + 78 * Math.PI;
const MAX_MARKERS = 18;

export function MeetJourneySlide({ stats, yearSearched, animate }: WrappedYear & { animate: boolean }) {
  const change = formatImprovement(stats.improvementFromFirst);
  const trace = useReveal(animate, 1600);
  const route = useAnimatedProps(() => ({ strokeDashoffset: LENGTH * (1 - trace.value) }));
  const stops = stats.totalMeets;
  const gap = LENGTH / Math.max(1, stops - 1);
  return (
    <>
      <SlideText size={21}>{`YOUR ${yearSearched} JOURNEY`}</SlideText>
      <SlideText
        size={70}
        color={ink.gold}
      >
        {meetCount(stops)}
      </SlideText>
      <PosterArt>
        <Svg
          width="100%"
          height="100%"
          viewBox="0 0 360 320"
        >
          <Circle
            cx="194"
            cy="141"
            r="119"
            fill={ink.pool}
          />
          <Path
            fill={ink.midnight}
            d="M0 251L108 63l66 93 48-65 138 160v36H0z"
          />
          <Path
            fill={ink.paper}
            d="M71 127l37-64 41 58-35-20-11 25-8-24zM196 126l26-35 34 40-35-14-7 19-4-18z"
          />
          <Path
            d={COURSE}
            fill="none"
            strokeWidth="38"
            stroke={ink.midnight}
            strokeLinecap="round"
          />
          <Route
            d={COURSE}
            fill="none"
            stroke={ink.gold}
            strokeWidth="24"
            strokeLinecap="round"
            strokeDasharray={[LENGTH, LENGTH]}
            animatedProps={route}
          />
          {stops > 1 && stops <= MAX_MARKERS && (
            <Path
              d={COURSE}
              fill="none"
              strokeWidth="14"
              strokeDasharray={[0.1, gap - 0.1]}
              strokeLinecap="round"
              stroke={ink.midnight}
            />
          )}
          {stops > 0 && (
            <G>
              <Path
                d="M268 115V25"
                stroke={ink.midnight}
                strokeWidth="8"
              />
              <Path
                fill={ink.flame}
                stroke={ink.midnight}
                strokeWidth="4"
                d="M268 23l69 21-69 21z"
              />
              <Circle
                cx="268"
                cy="115"
                r="13"
                stroke={ink.midnight}
                strokeWidth="6"
                fill={ink.paper}
              />
            </G>
          )}
        </Svg>
      </PosterArt>
      <SlideText color={ink.pool}>{stats.topMeet ? "Top Meet" : "Meet Results"}</SlideText>
      <SlideText
        size={32}
        numberOfLines={3}
      >
        {stats.topMeet ?? "No meet total recorded"}
      </SlideText>
      <View style={[wrappedStyles.row, { marginTop: 12 }]}>
        {stats.averageTotal > 0 && <SlideText style={{ flexShrink: 1 }}>{`${stats.averageTotal.toFixed(0)}kg average`}</SlideText>}
        {change !== null && <SlideText style={{ flexShrink: 1 }}>{`${change} first to last`}</SlideText>}
      </View>
    </>
  );
}
