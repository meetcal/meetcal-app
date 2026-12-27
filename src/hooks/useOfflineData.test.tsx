import * as Effect from "effect/Effect";
import { attempting } from "@/lib/effects";
import React from "react";
import { Alert } from "react-native";
import { act, create } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { BROWSE_CACHE_KEYS, OFFLINE_CACHE_KEYS } from "@/lib/database/offline-cache";
import { resetOfflineActivityForTests } from "@/lib/database/offline-activity";
import { meetDownloaded } from "@/lib/database/offline-datasets";
import { useOfflineData } from "@/hooks/useOfflineData";
import { SUBSCRIPTION_UNCHECKED_MESSAGE, SubscriptionUnchecked } from "@/lib/subscription-unchecked";
import { describeDownloadStatus, isRowStatusKnown } from "@/utils/offline";
import { deferred, flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";
import { whileRemovalsFail } from "@/test-support/stored";

const mockIsNetworkAvailable = jest.fn<Promise<boolean>, []>(async () => true);
jest.mock("@/lib/api/server-clock", () => jest.requireActual<typeof import("@/test-support/mocked-clock")>("@/test-support/mocked-clock").mockedServerClock(() => null));
jest.mock("@/lib/networkUtils", () => ({
  isNetworkAvailable: () => mockIsNetworkAvailable(),
}));

jest.mock("@/contexts/SubscriptionContext", () => ({
  useSubscription: () => ({ isSubscribed: true, isLoading: false }),
}));

const MEETS = [
  { name: "Meet A", dates: { start: "2099-06-20", end: "2099-06-22" } },
  { name: "Meet B", dates: { start: "2099-07-01", end: "2099-07-02" } },
];
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => ({ availableMeets: MEETS, currentMeets: () => MEETS, isLoading: false }),
}));

const mockFetchStandards = jest.fn(async () => {});
const mockFetchQualifyingTotals = jest.fn(async () => {});
jest.mock("@/lib/database/fetch-standards", () => ({
  standardsDownloaded: jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockFetchStandards()),
}));
jest.mock("@/lib/database/fetch-qualifying-totals", () => ({
  qualifyingTotalsDownloaded: jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockFetchQualifyingTotals()),
}));

const mockPrefetchMeetData = jest.fn(async (_meet: string, _options?: unknown) => {});
jest.mock("@/lib/database/meet-manager", () => ({
  fullMeetPrefetched: jest.requireActual<typeof import("@/test-support/mocked-downloads")>("@/test-support/mocked-downloads").mockedPrefetch((meet, options) => mockPrefetchMeetData(meet, options)),
}));

const mockGetExplicitlyDownloadedMeetIds = jest.fn(async () => new Set(["Meet A"]));
const mockClearMeetData = jest.fn(async (_meet: string, _options?: unknown) => {});
const mockClearAllAthleteHistory = jest.fn(async () => ({ failed: 0 }));
const mockMarkMeetExplicitlyDownloaded = jest.fn(async (..._args: unknown[]) => {});
const mockClearAllMeetData = jest.fn(async () => ({ failed: 0 }));
jest.mock("@/lib/database/athlete-history-clears", () => ({
  allAthleteHistoryCleared: jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockClearAllAthleteHistory()),
}));
jest.mock("@/lib/database/meet-data-clears", () => ({
  meetDataCleared: (meet: string, options?: unknown) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockClearMeetData(meet, options)),
  everyMeetCleared: jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockClearAllMeetData()),
}));
jest.mock("@/lib/database/meet-downloads-registry", () =>
  jest.requireActual<typeof import("@/test-support/mocked-downloads")>("@/test-support/mocked-downloads").mockedDownloads(() => ({ ids: mockGetExplicitlyDownloadedMeetIds, record: mockMarkMeetExplicitlyDownloaded })),
);
jest.mock("@/lib/database/meet-package-health", () => ({ downloadSyncTime: () => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(async () => 1) }));

type Hook = ReturnType<typeof useOfflineData>;
let captured: Hook | null = null;

function Harness() {
  const value = useOfflineData();
  React.useEffect(() => {
    captured = value;
  });
  return null;
}

type AlertButton = { text: string; onPress?: () => unknown };
let alertSpy: jest.SpyInstance;

async function tap(text: string) {
  const buttons = alertSpy.mock.calls.at(-1)?.[2] as AlertButton[];
  const button = buttons?.find((b) => b.text === text);
  if (!button?.onPress) throw new Error(`no "${text}" button on the last alert`);
  await act(async () => {
    await button.onPress?.();
  });
  await flushEffects();
}

async function mount() {
  const tree = renderTree(<Harness />);
  await flushEffects();
  return tree;
}

const cacheEntry = JSON.stringify({ data: { any: "rows" }, lastSynced: 1 });
const freshEntry = JSON.stringify({ data: { any: "fresh rows" }, lastSynced: 2 });

beforeEach(async () => {
  resetOfflineActivityForTests();
  jest.clearAllMocks();
  mockGetExplicitlyDownloadedMeetIds.mockImplementation(async () => new Set(["Meet A"]));
  captured = null;
  mockIsNetworkAvailable.mockReset();
  mockIsNetworkAvailable.mockResolvedValue(true);
  mockFetchStandards.mockImplementation(async () => {
    await AsyncStorage.setItem(OFFLINE_CACHE_KEYS.standards, freshEntry);
  });
  mockPrefetchMeetData.mockImplementation(async () => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  await AsyncStorage.clear();
  await AsyncStorage.setItem(OFFLINE_CACHE_KEYS.standards, cacheEntry);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("useOfflineData download statuses", () => {
  it("says the statuses are loading until they are read, then loaded", async () => {
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<Harness />);
    });
    expect(captured!.statusesLoad).toBe("loading");
    expect(captured!.formatLastSynced(undefined)).toBe("Checking…");

    await flushEffects();
    expect(captured!.statusesLoad).toBe("loaded");
    expect(captured!.downloadStatuses.standards?.isDownloaded).toBe(true);
    act(() => tree.unmount());
  });

  it("reports a failed read and does not offer Refresh All on it", async () => {
    mockGetExplicitlyDownloadedMeetIds.mockRejectedValueOnce(new Error("I/O error"));
    const tree = await mount();

    expect(captured!.statusesLoad).toBe("failed");
    expect(captured!.formatLastSynced(undefined)).toBe("Couldn't read offline data");
    const alerts = alertSpy.mock.calls.length;
    act(() => captured!.confirmRefreshAll());
    expect(alertSpy.mock.calls.length).toBe(alerts);
    act(() => tree.unmount());
  });

  it("marks only the download it could not read, and lets it be downloaded again", async () => {
    const getItem = jest.mocked(AsyncStorage.getItem);
    const read = getItem.getMockImplementation();
    getItem.mockImplementation(async (key: string) => {
      if (key === OFFLINE_CACHE_KEYS.wsoRecords) throw new Error("I/O error");
      return read?.(key) ?? null;
    });
    const tree = await mount();
    const { wsoRecords, standards, records } = captured!.downloadStatuses;
    expect(captured!.statusesLoad).toBe("loaded");
    expect(captured!.formatLastSynced(wsoRecords)).toBe("Couldn't read offline data");
    expect(captured!.isRowReady(wsoRecords)).toBe(true);
    expect(captured!.formatLastSynced(standards)).toMatch(/^Last synced/);
    expect(captured!.formatLastSynced(records)).toBe("Not downloaded yet");
    getItem.mockImplementation(read);
    act(() => tree.unmount());
  });

  it("refreshes what is downloaded when it runs, not when its confirmation opened", async () => {
    const tree = await mount();
    act(() => captured!.confirmRefreshAll());
    await AsyncStorage.setItem(OFFLINE_CACHE_KEYS.qualifyingTotals, cacheEntry);

    await tap("Refresh All");

    expect(mockFetchQualifyingTotals).toHaveBeenCalledTimes(1);
    act(() => tree.unmount());
  });
});

describe("describeDownloadStatus", () => {
  it("names the last sync once statuses are loaded", () => {
    expect(describeDownloadStatus("loaded", { isDownloaded: false, lastSynced: null })).toBe(
      "Not downloaded yet",
    );
    expect(
      describeDownloadStatus("loaded", { isDownloaded: true, lastSynced: Date.now() - 60_000 }),
    ).toMatch(/^Last synced /);
    expect(describeDownloadStatus("loaded", { isDownloaded: true, lastSynced: null })).toBe(
      "Download incomplete",
    );
    expect(describeDownloadStatus("loaded", undefined)).toBe("Checking…");
    expect(isRowStatusKnown("loaded", undefined)).toBe(false);
    expect(isRowStatusKnown("loaded", { isDownloaded: true, lastSynced: 1 })).toBe(true);
    expect(isRowStatusKnown("loading", { isDownloaded: true, lastSynced: 1 })).toBe(false);
  });
});

describe("useOfflineData refresh all", () => {
  it("keeps every download when Refresh All is tapped offline", async () => {
    mockIsNetworkAvailable.mockResolvedValue(false);
    const tree = await mount();
    expect(captured!.downloadStatuses.standards?.isDownloaded).toBe(true);

    act(() => captured!.confirmRefreshAll());
    await tap("Refresh All");

    await expect(AsyncStorage.getItem(OFFLINE_CACHE_KEYS.standards)).resolves.toBe(cacheEntry);
    expect(mockClearMeetData).not.toHaveBeenCalled();
    expect(mockFetchStandards).not.toHaveBeenCalled();
    expect(mockPrefetchMeetData).not.toHaveBeenCalled();
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("You're Offline");
    expect(captured!.isRefreshingAll).toBe(false);
    act(() => tree.unmount());
  });

  it("re-downloads only what was downloaded, over the old copy, and keeps athlete history", async () => {
    const tree = await mount();

    act(() => captured!.confirmRefreshAll());
    await tap("Refresh All");

    expect(mockFetchStandards).toHaveBeenCalledTimes(1);
    expect(mockFetchQualifyingTotals).not.toHaveBeenCalled();
    expect(mockPrefetchMeetData.mock.calls).toEqual([
      ["Meet A", { forceHistoryRefresh: true }],
    ]);
    expect(mockClearMeetData).not.toHaveBeenCalled();
    await expect(AsyncStorage.getItem(OFFLINE_CACHE_KEYS.standards)).resolves.toBe(freshEntry);
    expect(mockMarkMeetExplicitlyDownloaded).toHaveBeenCalledWith("Meet A", true, {
      endDate: "2099-06-22",
    });
    expect(mockClearAllAthleteHistory).not.toHaveBeenCalled();
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Refresh Complete");
    act(() => tree.unmount());
  });
});

describe("useOfflineData download", () => {
  it.each([
    [new SubscriptionUnchecked(), "Can't Confirm Your Subscription", SUBSCRIPTION_UNCHECKED_MESSAGE],
    [new Error("Network request failed"), "Download Failed", "Check your connection and available storage, then try again."],
  ])("gives the reason a download failed: %s", async (error, title, message) => {
    const tree = await mount();
    await act(() => captured!.handleDownload("standards", Effect.fail(error)));
    expect(alertSpy).toHaveBeenLastCalledWith(title, message);
    act(() => tree.unmount());
  });
});

describe("useOfflineData refresh all, partial failure", () => {
  it("keeps the old copy of an item whose API call fails and replaces the rest", async () => {
    mockFetchStandards.mockRejectedValueOnce(new Error("MeetCal API error 500"));
    const tree = await mount();

    act(() => captured!.confirmRefreshAll());
    await tap("Refresh All");

    await expect(AsyncStorage.getItem(OFFLINE_CACHE_KEYS.standards)).resolves.toBe(cacheEntry);
    expect(mockPrefetchMeetData).toHaveBeenCalledWith("Meet A", { forceHistoryRefresh: true });
    expect(mockClearMeetData).not.toHaveBeenCalled();
    expect(mockMarkMeetExplicitlyDownloaded).toHaveBeenCalledWith("Meet A", true, {
      endDate: "2099-06-22",
    });
    expect(mockMarkMeetExplicitlyDownloaded).not.toHaveBeenCalledWith("Meet A", false);

    const [title, message] = alertSpy.mock.calls.at(-1) ?? [];
    expect(title).toBe("Refresh Incomplete");
    expect(message).toContain("A/B Standards");
    expect(message).not.toContain("Meet A");
    expect(captured!.isRefreshingAll).toBe(false);
    act(() => tree.unmount());
  });

  it("keeps a meet whose re-download fails downloaded, with its data", async () => {
    mockPrefetchMeetData.mockRejectedValueOnce(
      new Error("Offline prefetch incomplete (Meet A): meet_package"),
    );
    const tree = await mount();

    act(() => captured!.confirmRefreshAll());
    await tap("Refresh All");

    expect(mockClearMeetData).not.toHaveBeenCalled();
    expect(mockMarkMeetExplicitlyDownloaded).not.toHaveBeenCalled();
    await expect(AsyncStorage.getItem(OFFLINE_CACHE_KEYS.standards)).resolves.toBe(freshEntry);

    const [title, message] = alertSpy.mock.calls.at(-1) ?? [];
    expect(title).toBe("Refresh Incomplete");
    expect(message).toContain("Meet A");
    expect(message).toContain("Some offline data may be incomplete");
    act(() => tree.unmount());
  });

  it("stops when the connection drops mid-refresh and reports every item not refreshed", async () => {
    const tree = await mount();
    mockIsNetworkAvailable.mockResolvedValueOnce(true).mockResolvedValue(false);
    mockFetchStandards.mockRejectedValueOnce(new Error("Network request failed"));

    act(() => captured!.confirmRefreshAll());
    await tap("Refresh All");

    await expect(AsyncStorage.getItem(OFFLINE_CACHE_KEYS.standards)).resolves.toBe(cacheEntry);
    expect(mockPrefetchMeetData).not.toHaveBeenCalled();
    expect(mockClearMeetData).not.toHaveBeenCalled();

    const [title, message] = alertSpy.mock.calls.at(-1) ?? [];
    expect(title).toBe("Refresh Failed");
    expect(message).toContain("connection was lost");
    expect(message).toContain("A/B Standards, Meet A");
    act(() => tree.unmount());
  });
});

describe("useOfflineData delete all", () => {
  it("removes every cache, every stored meet through the shared clear-all, and athlete history", async () => {
    await AsyncStorage.setItem(OFFLINE_CACHE_KEYS.qualifyingTotals, cacheEntry);
    const tree = await mount();

    act(() => captured!.confirmDeleteAll());
    await tap("Delete All");

    await expect(AsyncStorage.getItem(OFFLINE_CACHE_KEYS.standards)).resolves.toBeNull();
    await expect(AsyncStorage.getItem(OFFLINE_CACHE_KEYS.qualifyingTotals)).resolves.toBeNull();
    expect(mockClearAllMeetData).toHaveBeenCalledTimes(1);
    expect(mockClearMeetData).not.toHaveBeenCalled();
    expect(mockClearAllAthleteHistory).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Deleted");
    act(() => tree.unmount());
  });

  it("also removes the caches filled by browsing rankings, clubs and records", async () => {
    for (const key of BROWSE_CACHE_KEYS) await AsyncStorage.setItem(key, cacheEntry);
    const tree = await mount();

    act(() => captured!.confirmDeleteAll());
    await tap("Delete All");

    for (const key of [
      OFFLINE_CACHE_KEYS.nationalRankings,
      OFFLINE_CACHE_KEYS.clubAthletes,
      OFFLINE_CACHE_KEYS.clubMeets,
      OFFLINE_CACHE_KEYS.clubMeetStats,
      OFFLINE_CACHE_KEYS.wsoRecordsFiltered,
    ]) {
      await expect(AsyncStorage.getItem(key)).resolves.toBeNull();
    }
    act(() => tree.unmount());
  });

  it("re-reads the rows when it finishes, so they show not downloaded", async () => {
    await AsyncStorage.setItem(OFFLINE_CACHE_KEYS.qualifyingTotals, cacheEntry);
    const tree = await mount();
    expect(captured!.downloadStatuses.standards?.isDownloaded).toBe(true);
    expect(captured!.downloadStatuses.qualifyingTotals?.isDownloaded).toBe(true);

    act(() => captured!.confirmDeleteAll());
    await tap("Delete All");

    expect(captured!.isDeletingAll).toBe(false);
    expect(captured!.downloadStatuses.standards).toEqual({ isDownloaded: false, lastSynced: null });
    expect(captured!.downloadStatuses.qualifyingTotals).toEqual({
      isDownloaded: false,
      lastSynced: null,
    });
    act(() => tree.unmount());
  });
});

describe("useOfflineData single download", () => {
  const downloadMeetB = meetDownloaded({ name: "Meet B", endDate: "2099-07-02" });

  it("marks a meet downloaded, with its end date, only after the download succeeds", async () => {
    const tree = await mount();
    mockPrefetchMeetData.mockImplementation(async () => {
      expect(mockMarkMeetExplicitlyDownloaded).not.toHaveBeenCalled();
    });

    await act(async () => {
      await captured!.handleDownload("meet:Meet B", downloadMeetB);
    });
    await flushEffects();

    expect(mockPrefetchMeetData).toHaveBeenCalledTimes(1);
    expect(mockMarkMeetExplicitlyDownloaded).toHaveBeenCalledWith("Meet B", true, {
      endDate: "2099-07-02",
    });
    expect(captured!.downloadingItems.has("meet:Meet B")).toBe(false);
    act(() => tree.unmount());
  });

  it("surfaces a failed download and never marks the meet downloaded", async () => {
    const tree = await mount();
    mockPrefetchMeetData.mockRejectedValue(new Error("MeetCal API error 500"));

    await act(async () => {
      await captured!.handleDownload("meet:Meet B", downloadMeetB);
    });
    await flushEffects();

    expect(mockMarkMeetExplicitlyDownloaded).not.toHaveBeenCalled();
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Download Failed");
    expect(captured!.downloadingItems.size).toBe(0);
    act(() => tree.unmount());
  });
});

describe("useOfflineData single actions vs bulk actions", () => {
  it("does not remove an item whose Remove is confirmed while Refresh All runs", async () => {
    const gate = deferred();
    mockPrefetchMeetData.mockImplementation(() => gate.promise);
    const tree = await mount();

    const removeStandards = jest.fn(async () => {});
    await act(async () => {
      await captured!.handleDelete("A/B Standards", "standards", attempting(removeStandards));
    });
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Remove Download");
    const removeButtons = alertSpy.mock.calls.at(-1)?.[2] as AlertButton[];
    expect(removeButtons.find((b) => b.text === "Remove")?.onPress).toBeInstanceOf(Function);

    act(() => captured!.confirmRefreshAll());
    const refreshButtons = alertSpy.mock.calls.at(-1)?.[2] as AlertButton[];
    let refreshing!: Promise<unknown>;
    await act(async () => {
      refreshing = Promise.resolve(refreshButtons.find((b) => b.text === "Refresh All")?.onPress?.());
      await new Promise((r) => setTimeout(r, 0));
    });

    await act(async () => {
      await removeButtons.find((b) => b.text === "Remove")?.onPress?.();
    });
    expect(removeStandards).not.toHaveBeenCalled();

    await act(async () => {
      gate.resolve();
      await refreshing;
    });
    await flushEffects();
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Refresh Complete");
    act(() => tree.unmount());
  });

  it("ignores a row download while Refresh All runs", async () => {
    const gate = deferred();
    mockPrefetchMeetData.mockImplementation(() => gate.promise);
    const tree = await mount();

    act(() => captured!.confirmRefreshAll());
    await act(async () => {
      void (alertSpy.mock.calls.at(-1)?.[2] as AlertButton[])
        .find((b) => b.text === "Refresh All")
        ?.onPress?.();
      await new Promise((r) => setTimeout(r, 0));
    });

    const download = jest.fn(async () => {});
    await act(async () => {
      await captured!.handleDownload("meet:Meet B", attempting(download));
    });
    expect(download).not.toHaveBeenCalled();
    expect(mockMarkMeetExplicitlyDownloaded).not.toHaveBeenCalledWith("Meet B", true, expect.anything());

    await act(async () => {
      gate.resolve();
    });
    await flushEffects();
    act(() => tree.unmount());
  });

  it("runs one refresh when two queued Refresh All alerts are both confirmed", async () => {
    const gate = deferred();
    mockPrefetchMeetData.mockImplementation(() => gate.promise);
    const tree = await mount();

    act(() => captured!.confirmRefreshAll());
    const first = alertSpy.mock.calls.at(-1)?.[2] as AlertButton[];
    act(() => captured!.confirmRefreshAll());
    const second = alertSpy.mock.calls.at(-1)?.[2] as AlertButton[];

    await act(async () => {
      void first.find((b) => b.text === "Refresh All")?.onPress?.();
      void second.find((b) => b.text === "Refresh All")?.onPress?.();
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      gate.resolve();
    });
    await flushEffects();

    expect(mockFetchStandards).toHaveBeenCalledTimes(1);
    expect(mockPrefetchMeetData).toHaveBeenCalledTimes(1);
    act(() => tree.unmount());
  });

  it("refuses Refresh All and Delete All while a row download runs, then allows them", async () => {
    const gate = deferred();
    const tree = await mount();

    let downloading!: Promise<void>;
    await act(async () => {
      downloading = captured!.handleDownload("meet:Meet B", attempting(() => gate.promise));
    });

    act(() => captured!.confirmRefreshAll());
    await tap("Refresh All");
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Download in Progress");
    expect(mockFetchStandards).not.toHaveBeenCalled();

    act(() => captured!.confirmDeleteAll());
    await tap("Delete All");
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Download in Progress");
    expect(mockClearAllMeetData).not.toHaveBeenCalled();
    await expect(AsyncStorage.getItem(OFFLINE_CACHE_KEYS.standards)).resolves.toBe(cacheEntry);

    await act(async () => {
      gate.resolve();
      await downloading;
    });
    await flushEffects();

    act(() => captured!.confirmRefreshAll());
    await tap("Refresh All");
    expect(mockFetchStandards).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Refresh Complete");
    act(() => tree.unmount());
  });

  it("ignores a second tap on a row whose download is still running", async () => {
    const gate = deferred();
    const tree = await mount();
    const download = jest.fn(() => gate.promise);

    let taps!: Promise<unknown>;
    await act(async () => {
      taps = Promise.all([
        captured!.handleDownload("standards", attempting(download)),
        captured!.handleDownload("standards", attempting(download)),
      ]);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(download).toHaveBeenCalledTimes(1);

    await act(async () => {
      gate.resolve();
      await taps;
    });
    act(() => tree.unmount());
  });
});

describe("useOfflineData across a remount of the screen", () => {
  it("keeps Refresh All's claim after the user leaves and reopens the screen", async () => {
    const gate = deferred();
    mockPrefetchMeetData.mockImplementation(() => gate.promise);
    const first = await mount();

    act(() => captured!.confirmRefreshAll());
    let refreshing!: Promise<unknown>;
    await act(async () => {
      refreshing = Promise.resolve(
        (alertSpy.mock.calls.at(-1)?.[2] as AlertButton[])
          .find((b) => b.text === "Refresh All")
          ?.onPress?.(),
      );
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(mockPrefetchMeetData).toHaveBeenCalledTimes(1);

    act(() => first.unmount());
    const second = await mount();
    expect(captured!.isRefreshingAll).toBe(true);

    act(() => captured!.confirmDeleteAll());
    await act(async () => {
      await (alertSpy.mock.calls.at(-1)?.[2] as AlertButton[])
        .find((b) => b.text === "Delete All")
        ?.onPress?.();
    });
    expect(mockClearAllMeetData).not.toHaveBeenCalled();
    expect(mockClearAllAthleteHistory).not.toHaveBeenCalled();

    await act(async () => {
      await captured!.handleDownload("meet:Meet B", Effect.void);
    });
    expect(mockMarkMeetExplicitlyDownloaded).not.toHaveBeenCalledWith(
      "Meet B",
      true,
      expect.anything(),
    );

    await act(async () => {
      gate.resolve();
      await refreshing;
    });
    await flushEffects();

    expect(captured!.isRefreshingAll).toBe(false);
    expect(captured!.downloadingItems.size).toBe(0);
    expect(mockPrefetchMeetData).toHaveBeenCalledTimes(1);
    act(() => captured!.confirmDeleteAll());
    await tap("Delete All");
    expect(mockClearAllAthleteHistory).toHaveBeenCalledTimes(1);
    act(() => second.unmount());
  });

  it("shows a row download started by an earlier mount as still downloading", async () => {
    const gate = deferred();
    const first = await mount();
    let downloading!: Promise<void>;
    await act(async () => {
      downloading = captured!.handleDownload("standards", attempting(() => gate.promise));
    });
    act(() => first.unmount());

    const second = await mount();
    expect(captured!.downloadingItems.has("standards")).toBe(true);
    const again = jest.fn(async () => {});
    await act(async () => {
      await captured!.handleDownload("standards", attempting(again));
    });
    expect(again).not.toHaveBeenCalled();

    await act(async () => {
      gate.resolve();
      await downloading;
    });
    await flushEffects();
    expect(captured!.downloadingItems.has("standards")).toBe(false);
    act(() => second.unmount());
  });
});

describe("useOfflineData failure paths release their claim", () => {
  it("Delete All that fails part-way reports it, and the screen is usable again", async () => {
    mockClearAllAthleteHistory.mockRejectedValueOnce(new Error("disk full"));
    const tree = await mount();

    act(() => captured!.confirmDeleteAll());
    await tap("Delete All");

    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Delete Failed");
    expect(captured!.isDeletingAll).toBe(false);

    act(() => captured!.confirmDeleteAll());
    await tap("Delete All");
    expect(mockClearAllAthleteHistory).toHaveBeenCalledTimes(2);
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Deleted");
    act(() => tree.unmount());
  });

  it.each([
    ["a meet", () => mockClearAllMeetData.mockResolvedValueOnce({ failed: 1 })],
    ["the athletes' histories", () => mockClearAllAthleteHistory.mockResolvedValueOnce({ failed: 1 })],
  ])("Delete All reports %s it could not clear instead of Deleted", async (_, fail) => {
    fail();
    const tree = await mount();

    act(() => captured!.confirmDeleteAll());
    await tap("Delete All");

    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Delete Failed");
    expect(captured!.isDeletingAll).toBe(false);
    act(() => tree.unmount());
  });

  it.each([
    ["a downloaded data set", OFFLINE_CACHE_KEYS.records],
    ["a browse cache", BROWSE_CACHE_KEYS[0]],
  ])("Delete All still removes the rest when %s stays, and does not say Deleted", async (_, stuck) => {
    const tree = await mount();

    act(() => captured!.confirmDeleteAll());
    await whileRemovalsFail([stuck], () => tap("Delete All"));

    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Delete Failed");
    await expect(AsyncStorage.getItem(OFFLINE_CACHE_KEYS.standards)).resolves.toBeNull();
    expect(mockClearAllMeetData).toHaveBeenCalledTimes(1);
    act(() => tree.unmount());
  });

  it("Refresh All that throws keeps the downloads, says so, and can run again", async () => {
    mockIsNetworkAvailable.mockRejectedValueOnce(new Error("NetInfo unavailable"));
    const tree = await mount();

    act(() => captured!.confirmRefreshAll());
    await tap("Refresh All");

    const [title, message] = alertSpy.mock.calls.at(-1) ?? [];
    expect(title).toBe("Refresh Failed");
    expect(message).toBe("Please try again. Your downloaded data has been kept.");
    await expect(AsyncStorage.getItem(OFFLINE_CACHE_KEYS.standards)).resolves.toBe(cacheEntry);
    expect(captured!.isRefreshingAll).toBe(false);

    act(() => captured!.confirmRefreshAll());
    await tap("Refresh All");
    expect(mockFetchStandards).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Refresh Complete");
    act(() => tree.unmount());
  });

  it("a Remove that fails reports it and frees the row", async () => {
    const tree = await mount();
    const remove = jest.fn(async () => {
      throw new Error("storage error");
    });

    await act(async () => {
      await captured!.handleDelete("A/B Standards", "standards", attempting(remove));
    });
    await tap("Remove");

    expect(remove).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Remove Failed");
    expect(captured!.downloadingItems.has("standards")).toBe(false);
    const again = jest.fn(async () => {});
    await act(async () => {
      await captured!.handleDownload("standards", attempting(again));
    });
    expect(again).toHaveBeenCalledTimes(1);
    act(() => tree.unmount());
  });
});
