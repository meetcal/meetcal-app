import React from "react";
import { act, create } from "react-test-renderer";

import { networkListenerCount, setConnected } from "@/test-support/network";
import { OfflineIndicator } from "./OfflineIndicator";

jest.mock("@/components/ui/IconSymbol", () => ({ IconSymbol: () => null }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@/contexts/SubscriptionContext", () => ({
  useSubscription: () => ({ isUsingStaleCache: true, lastSyncTimestamp: 1 }),
}));
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => ({ selectedMeet: "Meet A" }),
}));
const mockGetLastSyncTime = jest.fn<Promise<number | null>, [string]>(async () => null);
jest.mock("@/lib/database/offline-store-index", () => ({
  getLastSyncTime: (meet: string) => mockGetLastSyncTime(meet),
}));

const WELL_PAST_BANNER_DELAY_MS = 60 * 1000;

const rendered = (tree: ReturnType<typeof create>) =>
  JSON.stringify(tree.toJSON() ?? null);

beforeEach(() => {
  jest.useFakeTimers();
  setConnected(true);
});

afterEach(() => {
  jest.useRealTimers();
});

describe("OfflineIndicator", () => {
  it("follows the connection, and stops watching on unmount", async () => {
    const listenersBefore = networkListenerCount();
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<OfflineIndicator />);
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

    act(() => {
      tree.unmount();
    });
    expect(networkListenerCount()).toBe(listenersBefore);
  });

  it("stays hidden online even when the subscription cache is stale", async () => {
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<OfflineIndicator />);
    });
    await act(async () => {
      jest.advanceTimersByTime(WELL_PAST_BANNER_DELAY_MS);
    });

    expect(rendered(tree)).not.toContain("Using Cached Data");
    expect(rendered(tree)).not.toContain("Offline Mode");
    act(() => {
      tree.unmount();
    });
  });

  it("shows how old the selected meet's data is, and never takes touches", async () => {
    setConnected(false);
    mockGetLastSyncTime.mockResolvedValue(Date.now() - 3 * 60 * 60 * 1000);

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<OfflineIndicator />);
    });
    await act(async () => {
      jest.advanceTimersByTime(WELL_PAST_BANNER_DELAY_MS);
    });

    expect(mockGetLastSyncTime).toHaveBeenCalledWith("Meet A");
    expect(rendered(tree)).toContain("Meet data synced 3h ago");
    expect(tree.toJSON()).toMatchObject({ props: { pointerEvents: "none" } });
    act(() => {
      tree.unmount();
    });
  });
});
