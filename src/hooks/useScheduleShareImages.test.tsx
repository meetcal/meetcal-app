import * as Effect from "effect/Effect";
import type { View } from "react-native";
import React from "react";
import { act, type ReactTestRenderer } from "react-test-renderer";
import { captureRef } from "react-native-view-shot";

import { useScheduleShareImages, type ScheduleShareImages } from "@/hooks/useScheduleShareImages";
import { showToast } from "@/lib/toast";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/lib/haptics", () => ({ lightImpact: jest.fn() }));
jest.mock("react-native-view-shot", () => ({ captureRef: jest.fn() }));

const capture = jest.mocked(captureRef);
const FAILED = { type: "error", message: "Failed to generate schedule image. Please try again." };

let images!: ScheduleShareImages;
let hasViews = true;
let hasEnded = false;
function Harness() {
  const value = useScheduleShareImages();
  React.useEffect(() => {
    images = value;
  });
  React.useLayoutEffect(() => {
    const view = value.captureViewsMounted && hasViews ? ({} as React.ComponentRef<typeof View>) : null;
    value.whiteViewRef.current = view;
    value.transparentViewRef.current = view;
  });
  return null;
}

describe("useScheduleShareImages", () => {
  let tree!: ReactTestRenderer;

  beforeEach(() => {
    jest.clearAllMocks();
    hasViews = true;
    hasEnded = false;
    tree = renderTree(<Harness />);
  });

  afterEach(() => act(() => tree.unmount()));

  const capturing = async (done: () => boolean) => {
    act(() => void Effect.runFork(images.imagesCaptured.pipe(Effect.ensuring(Effect.sync(() => (hasEnded = true))))));
    while (!done()) await flushEffects();
  };
  const captured = () => capturing(() => hasEnded);

  it("previews both backgrounds, and drops them when the preview closes", async () => {
    capture.mockResolvedValueOnce("file:///white.png").mockResolvedValueOnce("file:///clear.png");
    await captured();
    expect(images.preview).toMatchObject({
      visible: true,
      whiteImageUri: "file:///white.png",
      transparentImageUri: "file:///clear.png",
    });
    expect(capture).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ width: 850 }));

    act(() => images.preview.onClose());
    expect(images.captureViewsMounted).toBe(false);
    expect(images.preview).toMatchObject({ visible: false, whiteImageUri: null, transparentImageUri: null });
  });

  it("asks for both images at once", async () => {
    capture.mockReturnValueOnce(new Promise(() => {})).mockReturnValueOnce(new Promise(() => {}));
    await capturing(() => capture.mock.calls.length > 0);
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it("takes the capture views down and says so when a capture fails", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const refusal = new Error("no window");
    capture.mockResolvedValueOnce("file:///white.png").mockRejectedValueOnce(refusal);
    await captured();
    expect(images.captureViewsMounted).toBe(false);
    expect(images.preview.visible).toBe(false);
    expect(error).toHaveBeenCalledWith("Error capturing image:", refusal);
    expect(showToast).toHaveBeenCalledWith(FAILED);
    error.mockRestore();
  });

  it("says so when the views to capture never appeared", async () => {
    hasViews = false;
    await captured();
    expect(capture).not.toHaveBeenCalled();
    expect(images.captureViewsMounted).toBe(false);
    expect(showToast).toHaveBeenCalledWith(FAILED);
  });
});
