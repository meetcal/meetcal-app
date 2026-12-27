import { bugsAsFailures } from "@/lib/effects";
import { failureToasted } from "@/lib/failure-toast";
import { lightImpact } from "@/lib/haptics";
import { viewCaptured } from "@/lib/share-image";
import { showToast } from "@/lib/toast";
import * as Effect from "effect/Effect";
import type React from "react";
import { useRef, useState } from "react";
import type { View } from "react-native";

const SHARE_IMAGE_WIDTH = 850;
const CAPTURE_SETTLE_MS = 100;
const IMAGE_FAILED_MESSAGE = "Failed to generate schedule image. Please try again.";

const nextFrame = Effect.callback<void>((resume) => {
  requestAnimationFrame(() => resume(Effect.void));
});

type CaptureViewRef = React.RefObject<React.ComponentRef<typeof View> | null>;

export type ScheduleShareImagePreview = {
  visible: boolean;
  whiteImageUri: string | null;
  transparentImageUri: string | null;
  selectedIndex: number;
  onChangeIndex: (index: number) => void;
  onClose: () => void;
};

export type ScheduleShareImages = {
  captureViewsMounted: boolean;
  whiteViewRef: CaptureViewRef;
  transparentViewRef: CaptureViewRef;
  imagesCaptured: Effect.Effect<void>;
  preview: ScheduleShareImagePreview;
};

export function useScheduleShareImages(): ScheduleShareImages {
  const [whiteImageUri, setWhiteImageUri] = useState<string | null>(null);
  const [transparentImageUri, setTransparentImageUri] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [previewVisible, setPreviewVisible] = useState(false);
  const [captureViewsMounted, setCaptureViewsMounted] = useState(false);
  const whiteViewRef = useRef<React.ComponentRef<typeof View>>(null);
  const transparentViewRef = useRef<React.ComponentRef<typeof View>>(null);

  const imagesCaptured = Effect.gen(function* () {
    setCaptureViewsMounted(true);
    yield* nextFrame;

    if (!whiteViewRef.current || !transparentViewRef.current) {
      setCaptureViewsMounted(false);
      showToast({ type: "error", message: IMAGE_FAILED_MESSAGE });
      return;
    }

    yield* Effect.sleep(CAPTURE_SETTLE_MS);

    const [whiteUri, transparentUri] = yield* Effect.all(
      [
        viewCaptured(whiteViewRef.current, { width: SHARE_IMAGE_WIDTH }),
        viewCaptured(transparentViewRef.current, { width: SHARE_IMAGE_WIDTH }),
      ],
      { concurrency: "unbounded" },
    );
    setWhiteImageUri(whiteUri);
    setTransparentImageUri(transparentUri);
    setSelectedIndex(0);
    lightImpact();
    setPreviewVisible(true);
  }).pipe(
    bugsAsFailures,
    Effect.catch((failure) =>
      Effect.sync(() => setCaptureViewsMounted(false)).pipe(
        Effect.andThen(failureToasted("Error capturing image:", IMAGE_FAILED_MESSAGE)(failure)),
      ),
    ),
  );

  const closePreview = () => {
    setPreviewVisible(false);
    setWhiteImageUri(null);
    setTransparentImageUri(null);
    setCaptureViewsMounted(false);
  };

  return {
    captureViewsMounted,
    whiteViewRef,
    transparentViewRef,
    imagesCaptured,
    preview: {
      visible: previewVisible,
      whiteImageUri,
      transparentImageUri,
      selectedIndex,
      onChangeIndex: setSelectedIndex,
      onClose: closePreview,
    },
  };
}
