import * as Effect from "effect/Effect";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  Share,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStoryReducedMotion } from "@/components/wrapped/useReveal";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { attempting, bugsAsFailures } from "@/lib/effects";
import { failureToasted } from "@/lib/failure-toast";
import { showToast } from "@/lib/toast";
import { postersFor, WrappedSharePoster, WrappedSlide } from "@/components/wrapped/WrappedSlide";
import { SlideText } from "@/components/wrapped/SlideText";
import { wrappedStyles } from "@/components/wrapped/wrapped-styles";
import { BlackAlpha, Palette, WrappedPalette } from "@/constants/Palette";
import type { WrappedYear } from "@/lib/wrapped-search";
import { imageFileShared, viewCaptured } from "@/lib/share-image";
import { buildWrappedShareText } from "@/lib/wrapped-stats";
import { wrappedTapDirection } from "@/lib/wrapped-tap-zones";

function useKeepSlideAnchoredOnResize(
  pagerRef: React.RefObject<FlatList | null>,
  slideWidth: number,
  currentSlide: number,
) {
  const lastSlideWidthRef = useRef(slideWidth);
  useEffect(() => {
    if (lastSlideWidthRef.current === slideWidth) return;
    lastSlideWidthRef.current = slideWidth;
    pagerRef.current?.scrollToOffset({ offset: currentSlide * slideWidth, animated: false });
  }, [pagerRef, slideWidth, currentSlide]);
}

const sharedAsText = (wrapped: WrappedYear) =>
  attempting(() => Share.share({ message: buildWrappedShareText(wrapped.stats, wrapped.yearSearched) })).pipe(
    Effect.catch(
      failureToasted("Wrapped: text share failed", "Couldn't share your Wrapped. Please try again.", "warn"),
    ),
  );

export function WrappedStory({ wrapped, onClose }: { wrapped: WrappedYear; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const { width: screenWidth, height: windowHeight } = useWindowDimensions();
  const [slideHeight, setSlideHeight] = useState(windowHeight);
  const [currentSlide, setCurrentSlide] = useState(0);
  const reduced = useStoryReducedMotion();
  const posters = useMemo(() => postersFor(wrapped.stats), [wrapped.stats]);
  const flatListRef = useRef<FlatList>(null);
  const viewShotRef = useRef<React.ComponentRef<typeof View>>(null);
  const [sharing, setSharing] = useState<(typeof posters)[number]>();
  const isRecap = currentSlide === posters.length - 1;

  useKeepSlideAnchoredOnResize(flatListRef, screenWidth, currentSlide);

  const goToSlide = useCallback(
    (index: number) => {
      if (index >= 0 && index < posters.length) {
        flatListRef.current?.scrollToIndex({ index, animated: !reduced });
        setCurrentSlide(index);
      }
    },
    [reduced, posters.length],
  );

  const handleTapAtScreenX = useCallback(
    (pageX: number) => {
      const direction = wrappedTapDirection({
        pageX,
        windowWidth: screenWidth,
        insetLeft: insets.left,
        insetRight: insets.right,
      });
      if (direction !== 0) goToSlide(currentSlide + direction);
    },
    [currentSlide, screenWidth, insets.left, insets.right, goToSlide],
  );

  const unlessClosed = (share: Effect.Effect<unknown, Error>) =>
    Effect.suspend(() => (viewShotRef.current ? share : Effect.void));

  const shareWrapped = () => {
    Effect.runFork(
      viewCaptured(viewShotRef).pipe(
        Effect.flatMap((uri) => unlessClosed(imageFileShared(uri, `My ${wrapped.yearSearched} Weightlifting Wrapped!`))),
        bugsAsFailures,
        Effect.catch(() =>
          unlessClosed(
            sharing === posters.at(-1)
              ? sharedAsText(wrapped)
              : Effect.sync(() => showToast({ type: "error", message: "Couldn't share this page. Please try again." })),
          ),
        ),
        Effect.ensuring(Effect.sync(() => setSharing(undefined))),
      ),
    );
  };

  const onMomentumScrollEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const index = Math.round(e.nativeEvent.contentOffset.x / screenWidth);
      setCurrentSlide(index);
    },
    [screenWidth],
  );

  const renderSlide = useCallback(
    ({ item, index }: { item: (typeof posters)[number]; index: number }) => (
      <WrappedSlide
        poster={item}
        active={currentSlide === index}
        reduced={reduced}
        wrapped={wrapped}
        width={screenWidth}
        height={slideHeight}
        insets={insets}
        onTapAtScreenX={handleTapAtScreenX}
      />
    ),
    [wrapped, currentSlide, screenWidth, slideHeight, insets, handleTapAtScreenX, reduced],
  );

  return (
    <View style={wrappedStyles.storyContainer}>
      <StatusBar style={posters[currentSlide]?.color === WrappedPalette.paper ? "light" : "dark"} />
      <Stack.Screen options={{ headerShown: false }} />
      <FlatList
        ref={flatListRef}
        testID="wrapped-slides"
        onLayout={({ nativeEvent }) => setSlideHeight(nativeEvent.layout.height)}
        data={posters}
        renderItem={renderSlide}
        keyExtractor={(_, index) => String(index)}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        bounces={false}
        onMomentumScrollEnd={onMomentumScrollEnd}
        getItemLayout={(_, index) => ({ length: screenWidth, offset: screenWidth * index, index })}
        initialScrollIndex={0}
      />

      <View
        pointerEvents="box-none"
        style={[
          styles.dotsContainer,
          {
            bottom: insets.bottom + 4,
            left: insets.left + 20,
            right: insets.right + 20,
          },
        ]}
      >
        {posters.map((_, i) => (
          <Pressable
            key={i}
            onPress={() => goToSlide(i)}
            style={styles.slideDotTarget}
            accessibilityRole="button"
            accessibilityLabel={`Slide ${i + 1} of ${posters.length}`}
            accessibilityState={{ selected: currentSlide === i }}
          >
            <View
              style={{
                height: currentSlide === i ? 7 : 4,
                borderRadius: 4,
                backgroundColor: posters[currentSlide]?.color,
                opacity: i > currentSlide ? 0.3 : 1,
              }}
            />
          </Pressable>
        ))}
      </View>

      <View style={[styles.actions, { top: insets.top + 8, right: insets.right + 16 }]}>
        {!isRecap && (
          <Pressable
            style={({ pressed }) => [styles.action, pressed && { opacity: 0.7 }]}
            onPress={() => setSharing(posters[currentSlide])}
            disabled={!!sharing}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel="Share this page"
          >
            <IconSymbol name="square.and.arrow.up" size={18} color={Palette.white} />
          </Pressable>
        )}
        <Pressable
          style={styles.action}
          onPress={onClose}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel="Close Wrapped"
        >
          <IconSymbol name="xmark" size={18} color={Palette.white} />
        </Pressable>
      </View>

      {sharing && (
        <WrappedSharePoster
          poster={sharing}
          wrapped={wrapped}
          capture={viewShotRef}
          onReady={shareWrapped}
        />
      )}
      {isRecap && (
        <View
          style={[
            styles.shareOverlay,
            {
              bottom: insets.bottom + 48,
              left: insets.left + 24,
              right: insets.right + 24,
            },
          ]}
        >
          <Pressable
            style={({ pressed }) => [
              styles.shareActionButton,
              pressed && { opacity: 0.85, transform: [{ scale: 0.97 }] },
            ]}
            onPress={() => setSharing(posters[currentSlide])}
            disabled={!!sharing}
            accessibilityRole="button"
            accessibilityLabel="Share your Wrapped"
          >
            <IconSymbol name="square.and.arrow.up" size={20} color={WrappedPalette.midnight} />
            <SlideText style={styles.shareActionText}>Share Your Wrapped</SlideText>
          </Pressable>
          <Pressable
            style={({ pressed }) => [styles.searchAgainButton, pressed && { opacity: 0.7 }]}
            onPress={onClose}
            accessibilityRole="button"
          >
            <SlideText style={styles.searchAgainText}>Search Another Athlete</SlideText>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  actions: {
    position: "absolute",
    flexDirection: "row",
    gap: 10,
    zIndex: 10,
  },
  action: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: BlackAlpha[50],
    alignItems: "center",
    justifyContent: "center",
  },
  shareOverlay: {
    position: "absolute",
    left: 24,
    right: 24,
    zIndex: 10,
    alignItems: "center",
  },
  slideDotTarget: {
    flex: 1,
    maxWidth: 74,
    paddingHorizontal: 3,
    height: 44,
    justifyContent: "center",
  },
  dotsContainer: {
    position: "absolute",
    left: 0,
    right: 0,
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    zIndex: 10,
  },
  shareActionButton: {
    width: "100%",
    maxWidth: 460,
    backgroundColor: WrappedPalette.pool,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 16,
    gap: 10,
    borderRadius: 30,
  },
  shareActionText: {
    fontSize: 17,
    fontWeight: "900",
    color: WrappedPalette.midnight,
  },
  searchAgainButton: {
    paddingVertical: 14,
    paddingHorizontal: 24,
  },
  searchAgainText: {
    fontSize: 15,
    fontWeight: "600",
    color: WrappedPalette.paper,
    textDecorationLine: "underline",
  },
});
