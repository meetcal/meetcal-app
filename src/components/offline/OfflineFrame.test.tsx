import React, { useEffect } from "react";
import { StyleSheet } from "react-native";
import { type EdgeInsets, SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { act, create } from "react-test-renderer";

import { deferred } from "@/test-support/async";
import { networkListenerCount, setConnected } from "@/test-support/network";
import { useWindowInsets } from "@/contexts/WindowInsetsContext";
import { OfflineFrame } from "./OfflineFrame";

let mockMeet = "Meet A";
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => ({ selectedMeet: mockMeet }),
}));
const mockLastSyncedAt = jest.fn<Promise<number | null>, [string]>(async () => null);
jest.mock("@/lib/database/meet-data-reads", () => ({
  lastSyncedAt: (meet: string) =>
    jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockLastSyncedAt(meet)),
}));

const WELL_PAST_BANNER_DELAY_MS = 60 * 1000;

const WINDOW_INSETS = { top: 62, bottom: 34, left: 0, right: 0 };

let screenMounts = 0;
let seen: { screen: EdgeInsets; window: EdgeInsets } | null = null;

function Screen() {
  const screen = useSafeAreaInsets();
  const window = useWindowInsets();
  useEffect(() => {
    screenMounts += 1;
  }, []);
  useEffect(() => {
    seen = { screen, window };
  });
  return null;
}

const rendered = (tree: ReturnType<typeof create>) =>
  JSON.stringify(tree.toJSON() ?? null);

beforeEach(() => {
  jest.useFakeTimers();
  setConnected(true);
  screenMounts = 0;
  seen = null;
  mockMeet = "Meet A";
});

afterEach(() => {
  jest.useRealTimers();
});

describe("OfflineFrame", () => {
  it("follows the connection without remounting the screens, and stops watching on unmount", async () => {
    const listenersBefore = networkListenerCount();
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<OfflineFrame><Screen /></OfflineFrame>);
    });
    expect(networkListenerCount()).toBe(listenersBefore + 1);

    await act(async () => {
      jest.advanceTimersByTime(WELL_PAST_BANNER_DELAY_MS);
    });
    expect(rendered(tree)).not.toContain("Offline Mode");

    act(() => {
      setConnected(false);
    });
    expect(rendered(tree)).toContain("Offline Mode");

    act(() => {
      setConnected(true);
    });
    expect(rendered(tree)).not.toContain("Offline Mode");
    expect(screenMounts).toBe(1);

    act(() => {
      tree.unmount();
    });
    expect(networkListenerCount()).toBe(listenersBefore);
  });

  it("puts the screens under the banner, clear of the top inset it already covers", async () => {
    setConnected(true);
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <SafeAreaInsetsContext.Provider value={WINDOW_INSETS}>
          <OfflineFrame><Screen /></OfflineFrame>
        </SafeAreaInsetsContext.Provider>,
      );
    });
    await act(async () => {
      jest.advanceTimersByTime(WELL_PAST_BANNER_DELAY_MS);
    });
    expect(seen).toEqual({ screen: WINDOW_INSETS, window: WINDOW_INSETS });

    act(() => {
      setConnected(false);
    });
    expect(seen).toEqual({ screen: { ...WINDOW_INSETS, top: 0 }, window: WINDOW_INSETS });
    const banner = tree.root.findByProps({ testID: "offline-banner" });
    expect(StyleSheet.flatten(banner.props.style)).toMatchObject({ paddingTop: WINDOW_INSETS.top });
    expect(StyleSheet.flatten(banner.props.style).position).toBeUndefined();
    act(() => {
      tree.unmount();
    });
  });

  it("keeps its text off the top edge where the window has no top inset", async () => {
    setConnected(false);
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 34, left: 0, right: 84 }}>
          <OfflineFrame><Screen /></OfflineFrame>
        </SafeAreaInsetsContext.Provider>,
      );
    });
    await act(async () => {
      jest.advanceTimersByTime(WELL_PAST_BANNER_DELAY_MS);
    });
    const style = StyleSheet.flatten(tree.root.findByProps({ testID: "offline-banner" }).props.style);
    expect(style.paddingTop).toBeGreaterThan(0);
    expect(style.paddingTop).toBe(style.paddingBottom);
    act(() => {
      tree.unmount();
    });
  });

  it("shows how old the selected meet's data is", async () => {
    setConnected(false);
    mockLastSyncedAt.mockResolvedValue(Date.now() - 3 * 60 * 60 * 1000);

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<OfflineFrame><Screen /></OfflineFrame>);
    });
    await act(async () => {
      jest.advanceTimersByTime(WELL_PAST_BANNER_DELAY_MS);
    });

    expect(mockLastSyncedAt).toHaveBeenCalledWith("Meet A");
    expect(rendered(tree)).toContain("Meet data synced 3h ago");
    act(() => {
      tree.unmount();
    });
  });

  it("never shows one meet's age under another", async () => {
    setConnected(false);
    const hoursAgo = (hours: number) => Date.now() - hours * 60 * 60 * 1000;
    const slow = deferred<number | null>();
    mockLastSyncedAt.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(hoursAgo(2));

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<OfflineFrame><Screen /></OfflineFrame>);
    });
    mockMeet = "Meet B";
    await act(async () => {
      tree.update(<OfflineFrame><Screen /></OfflineFrame>);
    });
    await act(async () => {
      slow.resolve(hoursAgo(9));
    });
    await act(async () => {
      jest.advanceTimersByTime(WELL_PAST_BANNER_DELAY_MS);
    });
    expect(rendered(tree)).toContain("Meet data synced 2h ago");
    act(() => {
      tree.unmount();
    });
  });
});
