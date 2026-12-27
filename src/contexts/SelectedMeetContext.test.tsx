import { promised } from "@/lib/effects";
import React from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import { act, create } from "react-test-renderer";

import type { Meet, MeetName } from "@/data/types/meet";
import {
  SelectedMeetProvider,
  useSelectedMeet,
} from "@/contexts/SelectedMeetContext";
import { withMeetClear } from "@/lib/database/offline-clears";
import { RECONNECT_REFETCH_JITTER_MAX_MS } from "@/lib/networkUtils";
import { makeEndedMeet, makeMeet } from "@/test-support/meets";
import { dropAndRestoreConnection } from "@/test-support/network";
import { deferred, flushEffects, flushPromises } from "@/test-support/async";

const mockGetCachedMeets = jest.fn<Promise<Meet[]>, []>();
const mockFetchApiMeets = jest.fn<Promise<Meet[]>, []>();
const mockWarmMeetData = jest.fn<Promise<void>, [string]>(async () => {});
const mockPrefetchMeetData = jest.fn<Promise<void>, [string]>(async () => {});
const mockPrefetchCriticalMeetData = jest.fn<Promise<void>, [string]>(async () => {});
const mockIsMeetExplicitlyDownloaded = jest.fn<Promise<boolean>, [string]>(async () => true);
const mockFetchApiMeetByName = jest.fn<Promise<Meet | null>, [string]>();
const mockClearExpiredDownloadedMeets = jest.fn(async () => {});
const mockReindexAppEntities = jest.fn(async () => {});

const mockSyncManagerBuilds: MeetName[] = [];
const mockSyncManagerStarts: MeetName[] = [];
const mockSyncManagerStops: MeetName[] = [];

jest.mock("@/lib/database/meets-list-cache", () => jest.requireActual<typeof import("@/test-support/mocked-meets")>("@/test-support/mocked-meets").mockedMeetsStorage(() => mockGetCachedMeets()));
jest.mock("@/lib/database/meet-manager", () => ({
  meetWarmed: (...args: [string]) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockWarmMeetData(...args)),
  fullMeetPrefetched: (...args: [string]) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockPrefetchMeetData(...args)),
  quickMeetPrefetched: (...args: [string]) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockPrefetchCriticalMeetData(...args)),
}));

jest.mock("@/lib/database/downloaded-meet-expiry", () => ({
  expiredDownloadsCleared: () => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockClearExpiredDownloadedMeets()),
}));
jest.mock("@/lib/database/meet-downloads-registry", () =>
  jest.requireActual<typeof import("@/test-support/mocked-meets")>("@/test-support/mocked-meets").mockedMeetDownloads((meet) => mockIsMeetExplicitlyDownloaded(meet)),
);

const mockAwaitServerClock = jest.fn(async () => null);
jest.mock("@/lib/api/meets-api", () => jest.requireActual<typeof import("@/test-support/mocked-meets")>("@/test-support/mocked-meets").mockedMeetsRequests(() => mockFetchApiMeets(), (name) => mockFetchApiMeetByName(name)));
jest.mock("@/lib/api/server-clock", () => jest.requireActual<typeof import("@/test-support/mocked-clock")>("@/test-support/mocked-clock").mockedServerClock(() => null, () => mockAwaitServerClock()));

const mockPrimeScheduleCache = jest.fn((_meet: string) => undefined);
const mockPrimeScheduleFetch = jest.fn((_meet: string) => undefined);
jest.mock("@/lib/database/schedule-resource", () => ({
  primeScheduleCache: (meet: string) => mockPrimeScheduleCache(meet),
  primeScheduleFetch: (meet: string) => mockPrimeScheduleFetch(meet),
}));

jest.mock("@/utils/appIntents", () => ({
  reindexAppEntities: () => mockReindexAppEntities(),
}));

jest.mock("@/lib/database/sync-manager", () => ({
  SyncManager: class {
    meetId: string;
    constructor(meetId: string) {
      this.meetId = meetId;
      mockSyncManagerBuilds.push(meetId);
    }
    start() {
      mockSyncManagerStarts.push(this.meetId);
    }
    stopSync() {
      mockSyncManagerStops.push(this.meetId);
    }
  },
}));

const BEFORE_MEETS = new Date("2026-06-01T18:00:00Z");

let captured: ReturnType<typeof useSelectedMeet> | null = null;

function Harness() {
  const value = useSelectedMeet();
  React.useEffect(() => {
    captured = value;
  });
  return null;
}

const passReconnectJitter = () => {
  act(() => {
    jest.advanceTimersByTime(RECONNECT_REFETCH_JITTER_MAX_MS);
  });
};

describe("SelectedMeetProvider", () => {
  beforeEach(async () => {
    jest.useFakeTimers();
    jest.setSystemTime(BEFORE_MEETS);
    jest.clearAllMocks();
    mockSyncManagerBuilds.length = 0;
    mockSyncManagerStarts.length = 0;
    mockSyncManagerStops.length = 0;
    captured = null;
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    await AsyncStorage.clear();
    mockGetCachedMeets.mockResolvedValue([]);
    mockFetchApiMeetByName.mockResolvedValue(null);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it("does not let the launch's lookup replace a meet picked while it ran", async () => {
    await AsyncStorage.setItem("@selected_meet", "Archived Meet");
    const lookup = deferred<Meet | null>();
    mockGetCachedMeets.mockResolvedValue([makeMeet("Window Meet")]);
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    mockFetchApiMeetByName.mockReturnValue(lookup.promise);

    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(
        <SelectedMeetProvider>
          <Harness />
        </SelectedMeetProvider>,
      );
    });
    await flushEffects();
    expect(captured!.selectedMeet).toBeNull();

    await act(async () => {
      await captured!.setSelectedMeet("Window Meet");
    });
    await act(async () => {
      lookup.resolve(makeMeet("Archived Meet"));
    });
    await flushEffects();

    expect(captured!.selectedMeet).toBe("Window Meet");
    await expect(AsyncStorage.getItem("@selected_meet")).resolves.toBe("Window Meet");

    act(() => {
      tree.unmount();
    });
  });

  it("starts exactly one SyncManager per selected meet and stops it on unmount", async () => {
    mockFetchApiMeets.mockResolvedValue([makeMeet("Meet A")]);

    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(
        <React.StrictMode>
          <SelectedMeetProvider>
            <Harness />
          </SelectedMeetProvider>
        </React.StrictMode>,
      );
    });
    await flushEffects();

    expect(captured!.selectedMeet).toBe("Meet A");
    expect(mockSyncManagerBuilds).toEqual(["Meet A"]);
    expect(mockSyncManagerStarts).toEqual(["Meet A"]);
    expect(mockSyncManagerStops).toEqual([]);

    act(() => {
      tree.unmount();
    });
    expect(mockSyncManagerStops).toEqual(["Meet A"]);
  });

  it("refreshes the selected meet's details from a fresh list without restarting its sync", async () => {
    const cached = makeMeet("Meet A");
    const corrected: Meet = {
      ...cached,
      time: {
        timeZone: "Central",
        timeZoneIdentifier: "America/Chicago",
        abbreviation: "CDT",
        utcOffset: -5,
      },
      venueMapPdfUrl: "https://example.com/map.pdf",
    };
    mockGetCachedMeets.mockResolvedValue([cached]);
    mockFetchApiMeets.mockResolvedValue([corrected]);

    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(
        <SelectedMeetProvider>
          <Harness />
        </SelectedMeetProvider>,
      );
    });
    await flushEffects();
    await flushEffects();

    expect(captured!.selectedMeet).toBe("Meet A");
    expect(captured!.meetDetails).toEqual(corrected);
    expect(mockSyncManagerBuilds).toEqual(["Meet A"]);
    expect(mockWarmMeetData).toHaveBeenCalledTimes(1);

    const currentMeets = captured!.currentMeets;
    const moved: Meet = { ...corrected, dates: { start: "2026-06-21", end: "2026-06-23" } };
    mockFetchApiMeets.mockResolvedValue([moved]);
    await act(async () => {
      jest.advanceTimersByTime(5 * 60 * 1000);
    });
    await flushEffects();
    await flushEffects();
    expect(captured!.meetDetails).toEqual(moved);
    expect(currentMeets()).toEqual([moved]);
    expect(mockSyncManagerBuilds).toEqual(["Meet A"]);
    expect(mockWarmMeetData).toHaveBeenCalledTimes(1);

    act(() => {
      tree.unmount();
    });
  });

  it("keeps the context value identity across unrelated re-renders", async () => {
    mockFetchApiMeets.mockResolvedValue([makeMeet("Meet A")]);

    let rerender: () => void = () => {};
    function Parent() {
      const [, setTick] = React.useState(0);
      React.useEffect(() => {
        rerender = () => setTick((t) => t + 1);
      }, []);
      return (
        <SelectedMeetProvider>
          <Harness />
        </SelectedMeetProvider>
      );
    }

    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<Parent />);
    });
    await flushEffects();
    expect(captured!.selectedMeet).toBe("Meet A");

    const settled = captured!;
    act(() => {
      rerender();
    });
    act(() => {
      rerender();
    });

    expect(captured).toBe(settled);
    expect(captured!.setSelectedMeet).toBe(settled.setSelectedMeet);
    expect(captured!.forceSync).toBe(settled.forceSync);
    expect(captured!.refreshAvailableMeets).toBe(settled.refreshAvailableMeets);

    act(() => {
      tree.unmount();
    });
  });

  it("coalesces flapping reconnect edges into one jittered refetch", async () => {
    mockFetchApiMeets.mockResolvedValue([makeMeet("Meet A")]);

    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(
        <SelectedMeetProvider>
          <Harness />
        </SelectedMeetProvider>,
      );
    });
    await flushEffects();
    expect(captured!.selectedMeet).toBe("Meet A");
    const baseline = mockFetchApiMeets.mock.calls.length;

    act(() => {
      for (let i = 0; i < 4; i += 1) {
        dropAndRestoreConnection();
      }
    });
    expect(mockFetchApiMeets).toHaveBeenCalledTimes(baseline);

    passReconnectJitter();
    await flushEffects();
    expect(mockFetchApiMeets).toHaveBeenCalledTimes(baseline + 1);

    act(() => {
      dropAndRestoreConnection();
    });
    passReconnectJitter();
    await flushEffects();
    expect(mockFetchApiMeets).toHaveBeenCalledTimes(baseline + 2);

    act(() => {
      tree.unmount();
    });
  });
});

describe("SelectedMeetProvider persisted selection", () => {
  const SELECTED_MEET_KEY = "@selected_meet";
  const SELECTED_MEET_DETAILS_KEY = "@selected_meet_details";

  beforeEach(async () => {
    jest.useFakeTimers();
    jest.setSystemTime(BEFORE_MEETS);
    jest.clearAllMocks();
    captured = null;
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    await AsyncStorage.clear();
    mockGetCachedMeets.mockResolvedValue([makeMeet("Window Meet")]);
    mockFetchApiMeetByName.mockResolvedValue(null);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  async function mount() {
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(
        <SelectedMeetProvider>
          <Harness />
        </SelectedMeetProvider>,
      );
    });
    await flushEffects();
    await flushEffects();
    return tree;
  }

  it("rehydrates an out-of-window selection from its persisted details on an offline cold start", async () => {
    const outOfWindow = makeMeet("Archived Meet");
    await AsyncStorage.setItem(SELECTED_MEET_KEY, "Archived Meet");
    await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, JSON.stringify(outOfWindow));
    mockFetchApiMeetByName.mockRejectedValue(new Error("Network request failed"));
    mockFetchApiMeets.mockRejectedValue(new Error("Network request failed"));

    const tree = await mount();

    expect(captured!.selectedMeet).toBe("Archived Meet");
    expect(captured!.meetDetails?.venue.address.street).toBe("1 Main");
    expect(captured!.isLoading).toBe(false);
    act(() => tree.unmount());
  });

  it.each([
    ["an older shape without venue.address", JSON.stringify({ ...makeMeet("Archived Meet"), venue: { name: "x" } })],
    ["an array", "[]"],
  ])("does not hand persisted details that are %s to the Info tab", async (_label, raw) => {
    await AsyncStorage.setItem(SELECTED_MEET_KEY, "Archived Meet");
    await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, raw);
    mockFetchApiMeetByName.mockRejectedValue(new Error("Network request failed"));
    mockFetchApiMeets.mockRejectedValue(new Error("Network request failed"));

    const tree = await mount();

    expect(captured!.selectedMeet).toBe("Window Meet");
    expect(captured!.meetDetails?.name).toBe("Window Meet");
    await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBe("Archived Meet");
    act(() => tree.unmount());
  });

  it("forgets a stored meet only when an online lookup says it no longer exists", async () => {
    await AsyncStorage.setItem(SELECTED_MEET_KEY, "Deleted Meet");
    await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, JSON.stringify(makeMeet("Deleted Meet")));
    mockFetchApiMeetByName.mockResolvedValue(null);
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);

    const tree = await mount();

    expect(captured!.selectedMeet).toBe("Window Meet");
    await expect(AsyncStorage.getItem(SELECTED_MEET_DETAILS_KEY)).resolves.toBeNull();
    act(() => tree.unmount());
  });

  it("keeps the current meet and storage when selecting an unknown meet fails on the network", async () => {
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    const tree = await mount();
    expect(captured!.selectedMeet).toBe("Window Meet");
    await AsyncStorage.setItem(SELECTED_MEET_KEY, "Window Meet");

    mockFetchApiMeetByName.mockRejectedValue(new Error("timed out"));
    let failure: unknown = null;
    await act(async () => {
      failure = await captured!.setSelectedMeet("Elsewhere Meet" as MeetName).catch((e: unknown) => e);
    });

    expect((failure as Error).message).toBe("timed out");
    expect(captured!.selectedMeet).toBe("Window Meet");
    await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBe("Window Meet");
    act(() => tree.unmount());
  });

  it("remembers the meet the launch opened once the user picks it", async () => {
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    const tree = await mount();
    expect(captured!.selectedMeet).toBe("Window Meet");
    await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBeNull();

    await act(async () => {
      await captured!.setSelectedMeet("Window Meet" as MeetName);
    });

    await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBe("Window Meet");
    act(() => tree.unmount());
  });

  it("clears the selection when the meet definitively does not exist", async () => {
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    const tree = await mount();
    await AsyncStorage.setItem(SELECTED_MEET_KEY, "Window Meet");

    mockFetchApiMeetByName.mockResolvedValue(null);
    let failure: unknown = null;
    await act(async () => {
      failure = await captured!.setSelectedMeet("Typo Meet" as MeetName).catch((e: unknown) => e);
    });

    expect((failure as Error).message).toContain("not found");
    await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBeNull();
    expect(captured!.selectedMeet).toBe("Window Meet");
    act(() => tree.unmount());
  });

  it("rewrites persisted details when the fresh list corrects the selected meet", async () => {
    const stale = makeMeet("Window Meet");
    const corrected = { ...stale, venue: { ...stale.venue, name: "Moved venue" } };
    await AsyncStorage.setItem(SELECTED_MEET_KEY, "Window Meet");
    await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, JSON.stringify(stale));
    mockFetchApiMeets.mockResolvedValue([corrected]);

    const tree = await mount();

    expect(captured!.meetDetails).toEqual(corrected);
    await expect(AsyncStorage.getItem(SELECTED_MEET_DETAILS_KEY)).resolves.toBe(
      JSON.stringify(corrected),
    );
    act(() => tree.unmount());
  });

  it("persists an out-of-window selection's details for the next offline start", async () => {
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    const tree = await mount();

    mockFetchApiMeetByName.mockResolvedValue(makeMeet("Deep Link Meet"));
    await act(async () => {
      await captured!.setSelectedMeet("Deep Link Meet" as MeetName);
    });
    await flushEffects();

    expect(captured!.selectedMeet).toBe("Deep Link Meet");
    await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBe("Deep Link Meet");
    const persisted = JSON.parse((await AsyncStorage.getItem(SELECTED_MEET_DETAILS_KEY)) ?? "null");
    expect(persisted?.name).toBe("Deep Link Meet");
    act(() => tree.unmount());
  });

  describe("when the selected meet is missing from a fresh /meets list", () => {
    beforeEach(async () => {
      await AsyncStorage.setItem(SELECTED_MEET_KEY, "Old Meet");
      mockGetCachedMeets.mockResolvedValue([makeMeet("Old Meet"), makeMeet("Window Meet")]);
      mockFetchApiMeets.mockImplementation(async () => {
        await flushPromises();
        return [makeMeet("Window Meet")];
      });
    });

    it("keeps the selection and its storage when the by-name lookup fails", async () => {
      mockFetchApiMeetByName.mockRejectedValue(new Error("Network request failed"));
      const tree = await mount();

      expect(mockFetchApiMeetByName).toHaveBeenCalledWith("Old Meet");
      expect(captured!.selectedMeet).toBe("Old Meet");
      expect(captured!.meetDetails?.name).toBe("Old Meet");
      await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBe("Old Meet");
      act(() => tree.unmount());
    });

    it("keeps the selection and persists its details when the lookup finds it", async () => {
      const resolved: Meet = { ...makeMeet("Old Meet"), dates: { start: "2026-12-04", end: "2026-12-06" } };
      mockFetchApiMeetByName.mockResolvedValue(resolved);
      const tree = await mount();

      expect(captured!.selectedMeet).toBe("Old Meet");
      expect(captured!.meetDetails).toEqual(resolved);
      await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBe("Old Meet");
      const persisted: unknown = JSON.parse(
        (await AsyncStorage.getItem(SELECTED_MEET_DETAILS_KEY)) ?? "null",
      );
      expect(persisted).toEqual(resolved);
      act(() => tree.unmount());
    });

    it("opens on the first fresh meet and clears storage when the lookup says the meet is over", async () => {
      await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, JSON.stringify(makeMeet("Old Meet")));
      mockFetchApiMeetByName.mockResolvedValue({ ...makeMeet("Old Meet"), status: "completed" });
      const tree = await mount();
      await flushEffects();

      expect(captured!.selectedMeet).toBe("Window Meet");
      expect(captured!.meetDetails?.name).toBe("Window Meet");
      await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBeNull();
      await expect(AsyncStorage.getItem(SELECTED_MEET_DETAILS_KEY)).resolves.toBeNull();
      act(() => tree.unmount());
    });

    it("falls back to the first fresh meet and clears storage when the meet is gone", async () => {
      await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, JSON.stringify(makeMeet("Old Meet")));
      mockFetchApiMeetByName.mockResolvedValue(null);
      const tree = await mount();
      await flushEffects();

      expect(captured!.selectedMeet).toBe("Window Meet");
      expect(captured!.meetDetails?.name).toBe("Window Meet");
      await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBeNull();
      await expect(AsyncStorage.getItem(SELECTED_MEET_DETAILS_KEY)).resolves.toBeNull();
      act(() => tree.unmount());
    });
  });

  describe("opening the app on a stored meet that has ended", () => {
    it("opens on the first meet that is not over, from the cache before the list answers", async () => {
      await AsyncStorage.setItem(SELECTED_MEET_KEY, "Ended Meet");
      mockGetCachedMeets.mockResolvedValue([
        makeEndedMeet("Ended Meet"),
        makeEndedMeet("Also Ended Meet"),
        makeMeet("Window Meet"),
        makeMeet("Later Meet"),
      ]);
      const fresh = deferred<Meet[]>();
      mockFetchApiMeets.mockReturnValue(fresh.promise);

      const tree = await mount();

      expect(captured!.selectedMeet).toBe("Window Meet");
      expect(captured!.isLoading).toBe(false);
      expect(mockSyncManagerBuilds).not.toContain("Ended Meet");
      await act(async () => {
        fresh.resolve([makeMeet("Window Meet"), makeMeet("Later Meet")]);
      });
      await flushEffects();
      expect(captured!.selectedMeet).toBe("Window Meet");
      act(() => tree.unmount());
    });

    it("keeps a stored meet that is not over", async () => {
      await AsyncStorage.setItem(SELECTED_MEET_KEY, "Later Meet");
      mockGetCachedMeets.mockResolvedValue([makeMeet("Window Meet"), makeMeet("Later Meet")]);
      mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet"), makeMeet("Later Meet")]);

      const tree = await mount();

      expect(captured!.selectedMeet).toBe("Later Meet");
      await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBe("Later Meet");
      act(() => tree.unmount());
    });

    it("drops a stored meet the by-name lookup reports completed", async () => {
      await AsyncStorage.setItem(SELECTED_MEET_KEY, "Archived Meet");
      await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, JSON.stringify(makeMeet("Archived Meet")));
      mockFetchApiMeetByName.mockResolvedValue({ ...makeMeet("Archived Meet"), status: "completed" });
      mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);

      const tree = await mount();

      expect(captured!.selectedMeet).toBe("Window Meet");
      await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBeNull();
      await expect(AsyncStorage.getItem(SELECTED_MEET_DETAILS_KEY)).resolves.toBeNull();
      act(() => tree.unmount());
    });

    it("drops an ended meet's persisted details on an offline cold start", async () => {
      await AsyncStorage.setItem(SELECTED_MEET_KEY, "Archived Meet");
      await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, JSON.stringify(makeEndedMeet("Archived Meet")));
      mockFetchApiMeetByName.mockRejectedValue(new Error("Network request failed"));
      mockFetchApiMeets.mockRejectedValue(new Error("Network request failed"));

      const tree = await mount();

      expect(captured!.selectedMeet).toBe("Window Meet");
      await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBe("Archived Meet");
      act(() => tree.unmount());
    });

    it("keeps an ended meet's persisted details offline when every cached meet is over too", async () => {
      await AsyncStorage.setItem(SELECTED_MEET_KEY, "Archived Meet");
      await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, JSON.stringify(makeEndedMeet("Archived Meet")));
      mockGetCachedMeets.mockResolvedValue([makeEndedMeet("Window Meet")]);
      mockFetchApiMeetByName.mockRejectedValue(new Error("Network request failed"));
      mockFetchApiMeets.mockRejectedValue(new Error("Network request failed"));

      const tree = await mount();

      expect(captured!.selectedMeet).toBe("Archived Meet");
      act(() => tree.unmount());
    });

    it("keeps an ended meet selected this session through a list refresh", async () => {
      mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
      const tree = await mount();

      const ended = { ...makeEndedMeet("Deep Link Meet"), status: "completed" as const };
      mockFetchApiMeetByName.mockResolvedValue(ended);
      await act(async () => {
        await captured!.setSelectedMeet("Deep Link Meet" as MeetName);
      });
      await flushEffects();
      await flushEffects();

      expect(captured!.selectedMeet).toBe("Deep Link Meet");
      act(() => tree.unmount());
    });
  });

  it("restores the previous meet and rethrows when saving a new selection fails", async () => {
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet"), makeMeet("Other Meet")]);
    const tree = await mount();
    mockFetchApiMeetByName.mockResolvedValueOnce(makeMeet("Deep Link Meet"));
    await act(async () => {
      await captured!.setSelectedMeet("Deep Link Meet" as MeetName);
    });
    await flushEffects();
    expect(captured!.selectedMeet).toBe("Deep Link Meet");

    const diskFull = new Error("disk full");
    jest.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(diskFull);
    let failure: unknown = null;
    await act(async () => {
      failure = await captured!.setSelectedMeet("Other Meet" as MeetName).catch((e: unknown) => e);
    });
    await flushEffects();

    expect(failure).toBe(diskFull);
    expect(captured!.selectedMeet).toBe("Deep Link Meet");
    expect(captured!.meetDetails?.name).toBe("Deep Link Meet");
    expect(mockWarmMeetData).not.toHaveBeenCalledWith("Other Meet");
    act(() => tree.unmount());
  });

  it("refreshAvailableMeets rejects when the fresh list cannot be fetched, keeping the list", async () => {
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    const tree = await mount();

    const down = new Error("Network request failed");
    mockFetchApiMeets.mockRejectedValueOnce(down);
    let failure: unknown = null;
    await act(async () => {
      failure = await captured!.refreshAvailableMeets().catch((e: unknown) => e);
    });

    expect(failure).toBe(down);
    expect(captured!.availableMeets.map((m) => m.name)).toEqual(["Window Meet"]);
    act(() => tree.unmount());
  });

  it("runs the expiry sweep only once the fresh meets list has settled", async () => {
    let answer!: (meets: Meet[]) => void;
    mockFetchApiMeets.mockImplementation(
      () =>
        new Promise<Meet[]>((resolve) => {
          answer = resolve;
        }),
    );
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(
        <SelectedMeetProvider>
          <Harness />
        </SelectedMeetProvider>,
      );
    });
    await flushEffects();
    expect(mockFetchApiMeets).toHaveBeenCalled();
    expect(mockClearExpiredDownloadedMeets).not.toHaveBeenCalled();

    await act(async () => {
      answer([makeMeet("Window Meet")]);
    });
    await flushEffects();
    expect(mockClearExpiredDownloadedMeets).toHaveBeenCalledTimes(1);

    mockClearExpiredDownloadedMeets.mockClear();
    mockFetchApiMeets.mockImplementation(async () => {
      expect(mockClearExpiredDownloadedMeets).not.toHaveBeenCalled();
      return [makeMeet("Window Meet")];
    });
    await act(async () => {
      await captured!.refreshAvailableMeets();
    });
    expect(mockClearExpiredDownloadedMeets).toHaveBeenCalledTimes(1);
    act(() => tree.unmount());
  });

  it("finishes a refresh only once its expiry sweep has", async () => {
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    const tree = await mount();
    const sweep = deferred<void>();
    mockClearExpiredDownloadedMeets.mockImplementationOnce(() => sweep.promise);

    let refreshed = false;
    let refreshing!: Promise<void>;
    await act(async () => {
      refreshing = captured!.refreshAvailableMeets().then(() => {
        refreshed = true;
      });
    });
    await flushEffects();
    expect(refreshed).toBe(false);

    await act(async () => {
      sweep.resolve();
      await refreshing;
    });
    expect(refreshed).toBe(true);
    act(() => tree.unmount());
  });

  it("leaves the context value as it was when a refresh finds the same list", async () => {
    mockFetchApiMeets.mockImplementation(async () => [makeMeet("Window Meet")]);
    const tree = await mount();
    const settled = captured!;
    const reads = mockFetchApiMeets.mock.calls.length;

    await act(async () => {
      jest.advanceTimersByTime(5 * 60 * 1000);
    });
    await flushEffects();
    expect(mockFetchApiMeets).toHaveBeenCalledTimes(reads + 1);
    expect(captured).toBe(settled);

    await act(async () => {
      await captured!.refreshAvailableMeets();
    });
    await flushEffects();
    expect(mockFetchApiMeets).toHaveBeenCalledTimes(reads + 2);
    expect(captured).toBe(settled);
    act(() => tree.unmount());
  });

  it("does not ask for the meets list again when the user picks a meet", async () => {
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet"), makeMeet("Later Meet")]);
    const tree = await mount();
    expect(mockFetchApiMeets).toHaveBeenCalledTimes(1);

    await act(async () => {
      await captured!.setSelectedMeet("Later Meet" as MeetName);
    });
    await flushEffects();

    expect(captured!.selectedMeet).toBe("Later Meet");
    expect(mockFetchApiMeets).toHaveBeenCalledTimes(1);
    act(() => tree.unmount());
  });

  it("keeps the meets on screen when /meets answers with none", async () => {
    mockFetchApiMeets.mockResolvedValue([]);
    const tree = await mount();
    expect(captured!.availableMeets.map((m) => m.name)).toEqual(["Window Meet"]);

    await act(async () => {
      await captured!.refreshAvailableMeets();
    });
    expect(captured!.availableMeets.map((m) => m.name)).toEqual(["Window Meet"]);
    expect(captured!.selectedMeet).toBe("Window Meet");
    act(() => tree.unmount());
  });

  it("opens a meet once the list arrives after a launch with no connection and nothing stored", async () => {
    mockGetCachedMeets.mockResolvedValue([]);
    mockFetchApiMeets.mockRejectedValueOnce(new Error("Network request failed"));
    const tree = await mount();
    expect(captured!.selectedMeet).toBeNull();
    expect(captured!.isLoading).toBe(false);
    expect(captured!.meetsState).toBe("failed");

    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    act(() => {
      dropAndRestoreConnection();
    });
    passReconnectJitter();
    await flushEffects();
    await flushEffects();
    expect(captured!.selectedMeet).toBe("Window Meet");
    expect(captured!.meetsState).toBe("ready");
    act(() => tree.unmount());
  });

  describe("with no meets to show", () => {
    const refresh = async () => {
      let failure: unknown = null;
      await act(async () => {
        failure = await captured!.refreshAvailableMeets().catch((error: unknown) => error);
      });
      return failure;
    };

    beforeEach(() => {
      mockGetCachedMeets.mockResolvedValue([]);
    });

    it("says the list is loading until the first answer", async () => {
      const answer = deferred<Meet[]>();
      mockFetchApiMeets.mockImplementation(() => answer.promise);
      const tree = await mount();
      expect(captured!.meetsState).toBe("loading");

      await act(async () => answer.resolve([]));
      await flushEffects();
      expect(captured!.meetsState).toBe("ready");
      act(() => tree.unmount());
    });

    it("stops reporting a failure once a retry answers with no meets", async () => {
      mockFetchApiMeets.mockRejectedValueOnce(new Error("Network request failed"));
      const tree = await mount();
      expect(captured!.meetsState).toBe("failed");

      mockFetchApiMeets.mockResolvedValue([]);
      expect(await refresh()).toBeUndefined();
      expect(captured!.meetsState).toBe("ready");
      act(() => tree.unmount());
    });

    it("keeps reporting a failure while a retry runs and after it fails", async () => {
      mockFetchApiMeets.mockRejectedValueOnce(new Error("Network request failed"));
      const tree = await mount();

      const answer = deferred<Meet[]>();
      mockFetchApiMeets.mockImplementation(() => answer.promise);
      let failure: unknown = null;
      let retry!: Promise<void>;
      await act(async () => {
        retry = captured!.refreshAvailableMeets().catch((error: unknown) => {
          failure = error;
        });
      });
      expect(captured!.meetsState).toBe("failed");

      await act(async () => {
        answer.reject(new Error("Network request failed"));
        await retry;
      });
      expect(failure).toBeInstanceOf(Error);
      expect(captured!.meetsState).toBe("failed");
      act(() => tree.unmount());
    });

    it("reports a failed refresh after an answer with no meets, and runs the expiry sweep", async () => {
      mockFetchApiMeets.mockResolvedValue([]);
      const tree = await mount();
      expect(captured!.meetsState).toBe("ready");
      mockClearExpiredDownloadedMeets.mockClear();

      mockFetchApiMeets.mockRejectedValue(new Error("Network request failed"));
      expect(await refresh()).toBeInstanceOf(Error);
      expect(captured!.meetsState).toBe("failed");
      expect(mockClearExpiredDownloadedMeets).toHaveBeenCalled();
      act(() => tree.unmount());
    });

    it("opens a meet when a retry finds one", async () => {
      mockFetchApiMeets.mockRejectedValueOnce(new Error("Network request failed"));
      const tree = await mount();

      mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
      expect(await refresh()).toBeUndefined();
      await flushEffects();
      expect(captured!.meetsState).toBe("ready");
      expect(captured!.selectedMeet).toBe("Window Meet");
      act(() => tree.unmount());
    });
  });

  it("does not report a failed load while it shows a stored list", async () => {
    mockFetchApiMeets.mockRejectedValue(new Error("Network request failed"));
    const tree = await mount();
    expect(captured!.availableMeets).toHaveLength(1);
    expect(captured!.meetsState).toBe("ready");
    act(() => tree.unmount());
  });

  it("reports a launch on an out-of-window meet as pending until its lookup settles", async () => {
    await AsyncStorage.setItem(SELECTED_MEET_KEY, "Archived Meet");
    mockGetCachedMeets.mockResolvedValue([makeMeet("Window Meet")]);
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    const lookup = deferred<Meet | null>();
    mockFetchApiMeetByName.mockReturnValue(lookup.promise);

    const tree = await mount();
    expect(captured!.isLoading).toBe(false);
    expect(captured!.selectedMeet).toBeNull();
    expect(captured!.isResolvingStoredMeet).toBe(true);

    await act(async () => {
      lookup.resolve(makeMeet("Archived Meet"));
    });
    await flushEffects();
    expect(captured!.selectedMeet).toBe("Archived Meet");
    expect(captured!.isResolvingStoredMeet).toBe(false);
    act(() => tree.unmount());
  });

  describe("with no stored list and a connection that hangs", () => {
    let list = deferred<Meet[]>();

    beforeEach(async () => {
      list = deferred<Meet[]>();
      mockFetchApiMeets.mockReturnValue(list.promise);
      mockGetCachedMeets.mockResolvedValue([]);
      await AsyncStorage.setItem(SELECTED_MEET_KEY, "Old Meet");
      await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, JSON.stringify(makeMeet("Old Meet")));
    });

    afterEach(async () => {
      list.resolve([]);
      await flushEffects();
    });

    it("opens the stored details once the lookup gives up, without waiting for the list to give up too", async () => {
      mockFetchApiMeetByName.mockRejectedValue(new Error("timed out"));

      const tree = await mount();

      expect(captured!.selectedMeet).toBe("Old Meet");
      expect(captured!.isLoading).toBe(false);
      await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBe("Old Meet");
      act(() => tree.unmount());
    });

    it("asks for the stored meet once, and opens it when the list fails first", async () => {
      const lookup = deferred<Meet | null>();
      mockFetchApiMeets.mockRejectedValue(new Error("timed out"));
      mockFetchApiMeetByName.mockReturnValue(lookup.promise);
      const tree = await mount();
      expect(captured!.selectedMeet).toBeNull();

      await act(async () => lookup.reject(new Error("timed out")));
      await flushEffects();

      expect(captured!.selectedMeet).toBe("Old Meet");
      expect(mockFetchApiMeetByName).toHaveBeenCalledTimes(1);
      act(() => tree.unmount());
    });

    it("asks again when the lookup failed but the list arrived without the stored meet", async () => {
      await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, JSON.stringify(makeEndedMeet("Old Meet")));
      mockFetchApiMeetByName.mockRejectedValueOnce(new Error("timed out")).mockResolvedValue(makeMeet("Old Meet"));
      const tree = await mount();
      expect(captured!.selectedMeet).toBeNull();

      await act(async () => list.resolve([makeMeet("Window Meet")]));
      await flushEffects();

      expect(captured!.selectedMeet).toBe("Old Meet");
      act(() => tree.unmount());
    });

    it("leaves an ended stored meet to the list, which has the meet to open instead", async () => {
      await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, JSON.stringify(makeEndedMeet("Old Meet")));
      mockFetchApiMeetByName.mockResolvedValue(makeEndedMeet("Old Meet"));
      const tree = await mount();
      expect(captured!.selectedMeet).toBeNull();

      await act(async () => list.resolve([makeMeet("Window Meet")]));
      await flushEffects();

      expect(captured!.selectedMeet).toBe("Window Meet");
      act(() => tree.unmount());
    });

    it("keeps the meet the user picked while the lookup was out", async () => {
      const lookup = deferred<Meet | null>();
      mockFetchApiMeetByName.mockImplementation((name) => (name === "Old Meet" ? lookup.promise : Promise.resolve(makeMeet(name))));
      const tree = await mount();
      await act(async () => captured!.setSelectedMeet("Deep Link Meet" as MeetName));

      await act(async () => lookup.resolve(makeMeet("Old Meet")));
      await flushEffects();

      expect(captured!.selectedMeet).toBe("Deep Link Meet");
      act(() => tree.unmount());
    });
  });

  it("stops resolving when the lookup fails and nothing can stand in", async () => {
    await AsyncStorage.setItem(SELECTED_MEET_KEY, "Archived Meet");
    mockGetCachedMeets.mockResolvedValue([makeMeet("Window Meet")]);
    mockFetchApiMeets.mockRejectedValue(new Error("Network request failed"));
    mockFetchApiMeetByName.mockRejectedValue(new Error("Network request failed"));

    const tree = await mount();
    expect(captured!.isResolvingStoredMeet).toBe(false);
    act(() => tree.unmount());
  });

  it("reads the stored meet's schedule alongside the meets list on a launch only", async () => {
    await AsyncStorage.setItem(SELECTED_MEET_KEY, "Window Meet");
    mockGetCachedMeets.mockResolvedValue([makeMeet("Window Meet")]);
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    const tree = await mount();

    expect(mockPrimeScheduleCache).toHaveBeenCalledTimes(1);
    expect(mockPrimeScheduleCache).toHaveBeenCalledWith("Window Meet");
    expect(mockPrimeScheduleFetch).toHaveBeenCalledTimes(1);
    expect(mockPrimeScheduleFetch).toHaveBeenCalledWith("Window Meet");

    await act(async () => {
      jest.advanceTimersByTime(5 * 60 * 1000);
    });
    await flushEffects();
    expect(mockFetchApiMeets).toHaveBeenCalledTimes(2);
    expect(mockPrimeScheduleCache).toHaveBeenCalledTimes(1);
    expect(mockPrimeScheduleFetch).toHaveBeenCalledTimes(1);
    act(() => tree.unmount());
  });

  it("opens a stored meet the lookup found without waiting for the server clock", async () => {
    await AsyncStorage.setItem(SELECTED_MEET_KEY, "Archived Meet");
    mockGetCachedMeets.mockResolvedValue([makeMeet("Window Meet")]);
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    mockFetchApiMeetByName.mockResolvedValue(makeMeet("Archived Meet"));
    mockAwaitServerClock.mockImplementation(() => new Promise<null>(() => {}));

    const tree = await mount();
    expect(captured!.selectedMeet).toBe("Archived Meet");
    expect(mockPrimeScheduleFetch).toHaveBeenCalledWith("Archived Meet");
    act(() => tree.unmount());
    mockAwaitServerClock.mockImplementation(async () => null);
  });

  it("asks the server clock before forgetting a stored meet the device clock says is over", async () => {
    await AsyncStorage.setItem(SELECTED_MEET_KEY, "Ended Meet");
    mockGetCachedMeets.mockResolvedValue([makeMeet("Window Meet")]);
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    mockFetchApiMeetByName.mockResolvedValue(makeEndedMeet("Ended Meet"));
    let lookupsBeforeClock = 0;
    mockAwaitServerClock.mockImplementation(async () => {
      lookupsBeforeClock = mockFetchApiMeetByName.mock.calls.length;
      return null;
    });

    const tree = await mount();
    expect(lookupsBeforeClock).toBe(1);
    expect(captured!.selectedMeet).toBe("Window Meet");
    await expect(AsyncStorage.getItem(SELECTED_MEET_KEY)).resolves.toBeNull();
    act(() => tree.unmount());
  });

  it("does not prime a schedule when no meet is stored", async () => {
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    const tree = await mount();
    expect(mockPrimeScheduleCache).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("holds the launch meet's roster for the first screen, but not a meet the user picks", async () => {
    await AsyncStorage.setItem(SELECTED_MEET_KEY, "Window Meet");
    mockGetCachedMeets.mockResolvedValue([makeMeet("Window Meet"), makeMeet("Later Meet")]);
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet"), makeMeet("Later Meet")]);
    const tree = await mount();

    expect(mockWarmMeetData).toHaveBeenCalledTimes(1);
    const [launchMeet, launchOptions] = mockWarmMeetData.mock.calls[0] as unknown as [
      string,
      { rosterAfter?: Promise<unknown> } | undefined,
    ];
    expect(launchMeet).toBe("Window Meet");
    expect(launchOptions?.rosterAfter).toBeInstanceOf(Promise);

    await act(async () => {
      await captured!.setSelectedMeet("Later Meet" as MeetName);
    });
    const [pickedMeet, pickedOptions] = mockWarmMeetData.mock.calls.at(-1) as unknown as [
      string,
      unknown,
    ];
    expect(pickedMeet).toBe("Later Meet");
    expect(pickedOptions).toBeUndefined();
    act(() => tree.unmount());
  });

  it("forceSync rejects when the selected meet cannot be re-downloaded", async () => {
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    const tree = await mount();
    expect(captured!.selectedMeet).toBe("Window Meet");

    const down = new Error("Network request failed");
    mockPrefetchMeetData.mockRejectedValueOnce(down);
    let failure: unknown = null;
    await act(async () => {
      failure = await captured!.forceSync().catch((e: unknown) => e);
    });

    expect(mockPrefetchMeetData).toHaveBeenCalledWith("Window Meet");
    expect(failure).toBe(down);
    act(() => tree.unmount());
  });

  it("forceSync re-syncs a meet that is not downloaded without the full package and history", async () => {
    mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
    const tree = await mount();
    mockIsMeetExplicitlyDownloaded.mockResolvedValueOnce(false);
    mockPrefetchMeetData.mockClear();

    await act(async () => {
      await captured!.forceSync();
    });

    expect(mockPrefetchCriticalMeetData).toHaveBeenCalledWith("Window Meet");
    expect(mockPrefetchMeetData).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  describe("forceSync of a downloaded meet that is being removed", () => {
    const forceSyncWhile = async (lookingUp: () => Promise<void>) => {
      mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
      const tree = await mount();
      mockIsMeetExplicitlyDownloaded.mockImplementationOnce(() => lookingUp().then(() => true));
      mockPrefetchMeetData.mockClear();
      mockPrefetchCriticalMeetData.mockClear();
      await act(() => captured!.forceSync());
      expect(mockPrefetchMeetData).not.toHaveBeenCalled();
      expect(mockPrefetchCriticalMeetData).not.toHaveBeenCalled();
      act(() => tree.unmount());
    };

    it("does not download it when it was removed while the list of downloads was read", () =>
      forceSyncWhile(() => promised(withMeetClear("Window Meet", Effect.void))));

    it("does not download it while the removal is still running", async () => {
      const removed = deferred<void>();
      const removing = promised(withMeetClear("Window Meet", Effect.promise(() => removed.promise)));
      await forceSyncWhile(async () => {});
      removed.resolve();
      await removing;
    });
  });

  describe("what a failure leaves behind", () => {
    const disk = new Error("disk full");
    const bug = new TypeError("not a function");

    const choose = async (meet: string): Promise<unknown> => {
      let outcome: unknown;
      await act(async () => {
        outcome = await captured!.setSelectedMeet(meet as MeetName).catch((error: unknown) => error);
      });
      await flushEffects();
      return outcome;
    };

    it("opens the first listed meet when the chosen one does not exist", async () => {
      mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet"), makeMeet("Later Meet")]);
      const tree = await mount();
      await choose("Later Meet");
      expect(captured!.selectedMeet).toBe("Later Meet");

      await choose("Typo Meet");
      expect(captured!.selectedMeet).toBe("Window Meet");
      act(() => tree.unmount());
    });

    it("opens the first listed meet, and logs why, when the first choice cannot be saved", async () => {
      await AsyncStorage.setItem(SELECTED_MEET_KEY, "Archived Meet");
      mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet"), makeMeet("Later Meet")]);
      mockFetchApiMeetByName.mockReturnValue(new Promise<null>(() => {}));
      const tree = await mount();
      expect(captured!.selectedMeet).toBeNull();
      jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(disk);

      await expect(choose("Later Meet")).resolves.toBe(disk);
      expect(captured!.selectedMeet).toBe("Window Meet");
      expect(console.error).toHaveBeenCalledWith("Error saving selected meet:", disk);
      act(() => tree.unmount());
    });

    it("goes back to the meet the launch opened while the choice was still being looked up", async () => {
      const launched = deferred<Meet | null>();
      const chosen = deferred<Meet | null>();
      await AsyncStorage.setItem(SELECTED_MEET_KEY, "Archived Meet");
      mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
      mockFetchApiMeetByName.mockImplementation((name) => (name === "Archived Meet" ? launched.promise : chosen.promise));
      const tree = await mount();
      let choice!: Promise<unknown>;
      act(() => {
        choice = captured!.setSelectedMeet("Elsewhere Meet" as MeetName).catch((error: unknown) => error);
      });
      await act(async () => launched.resolve(makeMeet("Archived Meet")));
      await flushEffects();
      expect(captured!.selectedMeet).toBe("Archived Meet");

      jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(disk);
      await act(async () => chosen.resolve(makeMeet("Elsewhere Meet")));
      await expect(choice).resolves.toBe(disk);
      await flushEffects();
      expect(captured!.selectedMeet).toBe("Archived Meet");
      act(() => tree.unmount());
    });

    it("goes back to the meet that was open when a bug stops a choice", async () => {
      mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet"), makeMeet("Later Meet")]);
      const tree = await mount();
      mockReindexAppEntities.mockImplementationOnce(() => {
        throw bug;
      });

      await expect(choose("Later Meet")).resolves.toBe(bug);
      expect(captured!.selectedMeet).toBe("Window Meet");
      expect(console.error).toHaveBeenCalledWith("Error saving selected meet:", bug);
      act(() => tree.unmount());
    });

    it.each([
      ["the request fails", () => mockFetchApiMeetByName.mockRejectedValueOnce(disk), disk],
      ["a bug stops the request", () => jest.spyOn(jest.requireMock<typeof import("@/lib/api/meets-api")>("@/lib/api/meets-api"), "meetByName").mockReturnValueOnce(Effect.die(bug)), bug],
    ])("logs why an unlisted choice could not be looked up when %s", async (_case, breakLookup, error) => {
      mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
      const tree = await mount();
      breakLookup();

      await expect(choose("Elsewhere Meet")).resolves.toBe(error);
      expect(console.error).toHaveBeenCalledWith("Error looking up selected meet:", error);
      act(() => tree.unmount());
    });

    it("keeps no details of an unlisted meet once a listed one is chosen", async () => {
      mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
      const tree = await mount();
      mockFetchApiMeetByName.mockResolvedValueOnce(makeMeet("Elsewhere Meet"));
      await choose("Elsewhere Meet");
      await expect(AsyncStorage.getItem(SELECTED_MEET_DETAILS_KEY)).resolves.not.toBeNull();

      await choose("Window Meet");
      await expect(AsyncStorage.getItem(SELECTED_MEET_DETAILS_KEY)).resolves.toBeNull();
      act(() => tree.unmount());
    });

    it("sweeps expired downloads even when the refresh fails", async () => {
      mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
      const tree = await mount();
      mockClearExpiredDownloadedMeets.mockClear();
      mockFetchApiMeets.mockRejectedValue(disk);

      await act(async () => {
        await expect(captured!.refreshAvailableMeets()).rejects.toBe(disk);
      });
      expect(mockClearExpiredDownloadedMeets).toHaveBeenCalled();
      act(() => tree.unmount());
    });

    it("logs why a meet could not be prepared or synced", async () => {
      mockWarmMeetData.mockRejectedValueOnce(disk);
      mockFetchApiMeets.mockResolvedValue([makeMeet("Window Meet")]);
      const tree = await mount();
      expect(console.error).toHaveBeenCalledWith("Error preloading meet data:", disk);

      mockPrefetchMeetData.mockRejectedValueOnce(bug);
      await act(async () => {
        await expect(captured!.forceSync()).rejects.toBe(bug);
      });
      expect(console.error).toHaveBeenCalledWith("Error forcing sync:", bug);
      act(() => tree.unmount());
    });
  });
});
