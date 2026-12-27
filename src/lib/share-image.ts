import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Sharing from "expo-sharing";
import type * as ViewShot from "react-native-view-shot";

import { attempting } from "@/lib/effects";
import { failureToasted } from "@/lib/failure-toast";

export type CaptureTarget = Parameters<typeof ViewShot.captureRef>[0];

export class SharingUnavailable extends Data.TaggedError("SharingUnavailable")<{ message: string }> {}

export const sharingRequired = attempting(() => Sharing.isAvailableAsync()).pipe(
  Effect.flatMap((isAvailable) =>
    isAvailable
      ? Effect.void
      : Effect.fail(new SharingUnavailable({ message: "Sharing is not available on this device" })),
  ),
);

export const viewCaptured = (view: CaptureTarget, options?: { width?: number }) =>
  attempting(() => {
    // oxlint-disable-next-line typescript/no-require-imports -- Jest's CommonJS environment cannot run a dynamic import, and Metro keeps this require lazy too
    const viewShot: typeof ViewShot = require("react-native-view-shot");
    const { captureRef } = viewShot;
    return captureRef(view, {
      format: "png",
      quality: 1,
      result: "tmpfile",
      ...(options?.width !== undefined && { width: options.width }),
    });
  });

export const imageFileShared = (uri: string, dialogTitle: string) =>
  sharingRequired.pipe(
    Effect.andThen(attempting(() => Sharing.shareAsync(uri, { mimeType: "image/png", dialogTitle }))),
  );

export const imageShareFailureToasted = failureToasted("Error sharing image:", "Failed to share image");
