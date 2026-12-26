import React, { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import type { EdgeInsets } from "react-native-safe-area-context";
import { PosterLayout, SlideText } from "@/components/wrapped/SlideText";
import { ConsistencySlide } from "@/components/wrapped/slides/ConsistencySlide";
import { FavoriteAttemptSlide } from "@/components/wrapped/slides/FavoriteAttemptSlide";
import { MeetJourneySlide } from "@/components/wrapped/slides/MeetJourneySlide";
import { ShareSlide } from "@/components/wrapped/slides/ShareSlide";
import { TitleSlide } from "@/components/wrapped/slides/TitleSlide";
import { TotalWeightSlide } from "@/components/wrapped/slides/TotalWeightSlide";
import { YearBestsSlide } from "@/components/wrapped/slides/YearBestsSlide";
import { WrappedPalette as ink } from "@/constants/Palette";
import type { WrappedYear } from "@/hooks/useWrappedSearch";
import { usableWidth } from "@/lib/window-span";
import { MISSING_REFERENCE_VALUE } from "@/lib/reference-values";
import type { WrappedStats } from "@/types/wrapped";

const posters = [
  { page: TitleSlide, backgroundColor: ink.blue, color: ink.paper },
  { page: TotalWeightSlide, backgroundColor: ink.peach, color: ink.midnight },
  { page: YearBestsSlide, backgroundColor: ink.midnight, color: ink.paper },
  { page: ConsistencySlide, backgroundColor: ink.pool, color: ink.midnight },
  { page: MeetJourneySlide, backgroundColor: ink.blue, color: ink.paper },
  { page: FavoriteAttemptSlide, backgroundColor: ink.gold, color: ink.midnight },
  { page: ShareSlide, backgroundColor: ink.midnight, color: ink.paper },
];

export function postersFor(stats: WrappedStats) {
  return posters.filter(({ page }) => {
    if (page === TotalWeightSlide) return stats.totalWeightLifted > 0;
    if (page === YearBestsSlide) return stats.bestSnatch > 0 || stats.bestCleanJerk > 0 || stats.bestTotal > 0;
    if (page === ConsistencySlide) return stats.makePercentage !== null;
    if (page === FavoriteAttemptSlide) return stats.favoriteAttempt !== MISSING_REFERENCE_VALUE;
    return true;
  });
}

export function WrappedSharePoster({
  poster: { page: Page, backgroundColor, color },
  wrapped,
  capture,
  onReady,
}: {
  poster: (typeof posters)[number];
  wrapped: WrappedYear;
  capture: React.RefObject<React.ComponentRef<typeof View> | null>;
  onReady: () => void;
}) {
  const recap = Page === ShareSlide;
  return (
    <View
      testID="wrapped-share-poster"
      ref={capture}
      collapsable={false}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={onReady}
      style={{
        position: "absolute",
        left: -1000,
        top: 0,
        width: 360,
        height: 640,
        backgroundColor,
        padding: recap ? 0 : 24,
      }}
    >
      {!recap && (
        <View style={{ marginBottom: 24 }}>
          <SlideText color={color}>{`MeetCal / ${wrapped.yearSearched}`}</SlideText>
          {Page !== TitleSlide && <SlideText color={color} size={22}>{wrapped.athleteName}</SlideText>}
        </View>
      )}
      <Page {...wrapped} animate={false} />
    </View>
  );
}

export function WrappedSlide({
  poster,
  active,
  reduced,
  wrapped,
  width,
  height,
  insets,
  onTapAtScreenX,
}: {
  poster: (typeof posters)[number];
  active: boolean;
  reduced: boolean;
  wrapped: WrappedYear;
  width: number;
  height: number;
  insets: EdgeInsets;
  onTapAtScreenX: (pageX: number) => void;
}) {
  const { page: Page, backgroundColor, color } = poster;
  const [reveal, setReveal] = useState<"waiting" | "playing" | "still">(active ? "playing" : "waiting");
  useEffect(() => {
    if (reduced && (active || reveal === "playing")) setReveal("still");
    else if (active && reveal === "waiting") setReveal("playing");
  }, [active, reduced, reveal]);
  const span = usableWidth({ windowWidth: width, insetLeft: insets.left, insetRight: insets.right });
  const room = height - insets.top - insets.bottom;
  const wide = span >= 720 && Page !== ShareSlide;
  const scale = Math.min(1.35, span / 360, room / 665);
  return (
    <View style={{ width, height, backgroundColor, overflow: "hidden" }}>
      <Pressable
        style={{
          flex: 1,
          paddingTop: insets.top + 14,
          paddingBottom: insets.bottom + (Page === ShareSlide ? 170 : 66),
          paddingLeft: insets.left + 24,
          paddingRight: insets.right + 24,
        }}
        onPress={(e) => onTapAtScreenX(e.nativeEvent.pageX)}
      >
        <SlideText size={18} color={color} style={{ marginBottom: room * 0.045, marginRight: 82 }}>
          MeetCal / {wrapped.yearSearched}
        </SlideText>
        <PosterLayout value={{ scale, wide, waiting: reveal === "waiting" && !reduced }}>
          <View style={{ flex: 1, width: wide ? "45%" : "100%", justifyContent: "center" }}>
            <Page {...wrapped} animate={!reduced && reveal !== "still"} />
          </View>
        </PosterLayout>
      </Pressable>
    </View>
  );
}
