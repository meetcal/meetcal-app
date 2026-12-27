import * as Sharing from "expo-sharing";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { captureRef } from "react-native-view-shot";

import MeetResultsByClubScreen from "@/app/comp-data/club-results/results";
import { posthog } from "@/lib/posthog";
import { showToast } from "@/lib/toast";
import { flushEffects } from "@/test-support/async";
import { itemAt } from "@/test-support/checked-access";

type PreviewProps = { visible: boolean; imageUri: string | null; onShare: () => void };
const mockPreview = jest.fn((_props: PreviewProps) => null);

jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ club: "Barbell Club", meet: "Meet A" }),
}));
jest.mock("@/components/ui/SubscriptionGate", () => jest.requireActual("@/test-support/open-subscription-gate"));
jest.mock("@/components/club-results/ClubRecapHero", () => ({ ClubRecapHero: () => null }));
jest.mock("@/components/club-results/ClubRecapStats", () => ({ ClubRecapStats: () => null }));
jest.mock("@/components/club-results/ClubRecapTopBar", () => ({ ClubRecapTopBar: () => null }));
jest.mock("@/components/club-results/ShareableRecapView", () => ({ ShareableRecapView: () => null }));
jest.mock("@/components/club-results/RecapPreviewModal", () => ({
  RecapPreviewModal: (props: PreviewProps) => mockPreview(props),
}));
jest.mock("@/hooks/useMutableResource", () => ({
  useMutableResource: () => ({ data: { totalAthletes: 3 }, isInitialLoading: false, error: null, refresh: jest.fn() }),
}));
jest.mock("@/hooks/useIsOffline", () => ({ useIsOffline: () => ({ isOffline: false, hasChecked: true }) }));
jest.mock("@/hooks/useScreenInsets", () => ({ useScreenHorizontalInsets: () => ({}) }));
jest.mock("@/lib/posthog", () => ({ posthog: { capture: jest.fn() } }));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("react-native-view-shot", () => ({ captureRef: jest.fn(async () => "file:///recap.png") }));
jest.mock("expo-sharing", () => ({ isAvailableAsync: jest.fn(async () => true), shareAsync: jest.fn(async () => {}) }));

const events = () => jest.mocked(posthog.capture).mock.calls.map(([event]) => event);
const preview = () => itemAt(mockPreview.mock.calls, -1)[0];

describe("sharing a club's meet recap", () => {
  let tree!: ReactTestRenderer;
  let error: jest.SpyInstance;
  const button = () => tree.root.findAllByProps({ accessibilityLabel: "Share Meet Recap" }).find((node) => node.props.onPress)!;
  const generate = async () => {
    act(() => {
      button().props.onPress();
    });
    await flushEffects();
  };

  beforeEach(() => {
    jest.clearAllMocks();
    error = jest.spyOn(console, "error").mockImplementation(() => {});
    act(() => {
      tree = create(<MeetResultsByClubScreen />, { createNodeMock: () => ({}) });
    });
  });

  afterEach(() => {
    act(() => tree.unmount());
    error.mockRestore();
  });

  it("shows the image it made and records the share once it is shared", async () => {
    act(() => {
      button().props.onPress();
    });
    expect(button().props.disabled).toBe(true);
    await flushEffects();
    expect(button().props.disabled).toBe(false);
    expect(preview()).toMatchObject({ visible: true, imageUri: "file:///recap.png" });

    preview().onShare();
    await flushEffects();
    expect(Sharing.shareAsync).toHaveBeenCalledWith("file:///recap.png", { mimeType: "image/png", dialogTitle: "Share Meet Recap" });
    expect(events()).toEqual(["screen_viewed", "club_meet_recap_generated", "club_meet_recap_shared"]);
  });

  it("says so when the image cannot be made, and lets the person try again", async () => {
    const refusal = new Error("no window");
    jest.mocked(captureRef).mockRejectedValueOnce(refusal);
    await generate();
    expect(preview().visible).toBe(false);
    expect(button().props.disabled).toBe(false);
    expect(showToast).toHaveBeenCalledWith({ type: "error", message: "Failed to generate image" });
    expect(error).toHaveBeenCalledWith("Error generating image:", refusal);
  });

  it("says so, and records no share, when the share sheet fails or is missing", async () => {
    await generate();
    jest.mocked(Sharing.shareAsync).mockRejectedValueOnce(new Error("share sheet"));
    preview().onShare();
    await flushEffects();
    jest.mocked(Sharing.isAvailableAsync).mockResolvedValueOnce(false);
    preview().onShare();
    await flushEffects();
    expect(jest.mocked(showToast).mock.calls).toEqual([
      [{ type: "error", message: "Failed to share image" }],
      [{ type: "error", message: "Failed to share image" }],
    ]);
    expect(events()).not.toContain("club_meet_recap_shared");
  });
});
