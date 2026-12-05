import * as Sharing from "expo-sharing";
import type * as ViewShot from "react-native-view-shot";

export type CaptureTarget = Parameters<typeof ViewShot.captureRef>[0];

export function captureViewAsPng(
  view: CaptureTarget,
  options?: { width?: number },
): Promise<string> {
  // oxlint-disable-next-line typescript/no-require-imports -- Jest's CommonJS environment cannot run a dynamic import, and Metro keeps this require lazy too
  const viewShot: typeof ViewShot = require("react-native-view-shot");
  const { captureRef } = viewShot;
  return captureRef(view, {
    format: "png",
    quality: 1,
    result: "tmpfile",
    ...(options?.width !== undefined && { width: options.width }),
  });
}

export async function shareImageFile(
  uri: string,
  dialogTitle: string,
): Promise<void> {
  const isAvailable = await Sharing.isAvailableAsync();
  if (!isAvailable) {
    throw new Error("Sharing is not available on this device");
  }

  await Sharing.shareAsync(uri, {
    mimeType: "image/png",
    dialogTitle,
  });
}
