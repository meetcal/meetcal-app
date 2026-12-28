import { mockIsNetworkAvailable } from "@/test-support/mocked-network";
import { mockPrefetchMeetData } from "@/test-support/mocked-downloads";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  claimOfflineBulk,
  claimOfflineItem,
  getOfflineActivity,
  resetOfflineActivityForTests,
} from "@/lib/database/offline-activity";
import { cachedMeetDataCleared, clearCacheToast, type ClearCacheDeps } from "@/lib/database/clear-cache";
import { MEETS_LIST_CACHE_KEY, meetsListSaved } from "@/lib/database/meets-list-cache";
import { withDownloadDates } from "@/lib/database/meet-downloads-registry";
import { attempting } from "@/lib/effects";
import { promised } from "@/test-support/promising";
import { BROWSE_CACHE_KEYS } from "@/lib/database/offline-cache";
import { PACKAGE_ETAG_STORAGE_KEY } from "@/lib/database/package-etags";
import * as Effect from "effect/Effect";
import * as meetDataClears from "@/lib/database/meet-data-clears";
import { deferred, flushPromises, until } from "@/test-support/async";
import { failNextWriteOf, whileFirstReads, whileReadFails, whileRemovalsFail } from "@/test-support/stored";
import { storeSchedule } from "@/test-support/stored-schedule";
import { makeEndedMeet, makeMeet } from "@/test-support/meets";
import { clearExpiredDownloadedMeets, getExplicitMeetDownloadEntries, markMeetExplicitlyDownloaded, savePackageEtag, setCachedMeets } from "@/test-support/promised";

let mockTrustedNow: Date | null = null;
const mockAwaitServerClock = jest.fn(async (): Promise<unknown> => null);
jest.mock("@/lib/api/server-clock", () => ({
  ...jest.requireActual("@/lib/api/server-clock"),
  ...jest.requireActual<typeof import("@/test-support/mocked-clock")>("@/test-support/mocked-clock").mockedServerClock(() => mockTrustedNow, () => mockAwaitServerClock()),
}));
jest.mock("@/lib/database/meet-manager", () => ({
  ...jest.requireActual("@/lib/database/meet-manager"),
  ...jest.requireActual<typeof import("@/test-support/mocked-downloads")>("@/test-support/mocked-downloads").mockedMeetManager,
}));

jest.mock("@/lib/networkUtils", () => jest.requireActual("@/test-support/mocked-network"));

const HISTORY_KEY = "meetcal_athlete_history_Jane Doe";

async function seedDownloads(): Promise<void> {
  await AsyncStorage.setItem(HISTORY_KEY, "blob");
}

type PromisedDeps = Pick<ClearCacheDeps, "currentMeets"> & {
  refreshAvailableMeets: () => Promise<void>;
  refreshSelectedMeet: () => Promise<void>;
};

const clearCachedMeetData = ({ refreshAvailableMeets, refreshSelectedMeet, currentMeets }: PromisedDeps) =>
  promised(cachedMeetDataCleared({
    currentMeets,
    availableMeetsRefreshed: attempting(refreshAvailableMeets),
    selectedMeetSynced: attempting(refreshSelectedMeet),
  }));

function deps(overrides: Partial<PromisedDeps> = {}) {
  return {
    refreshAvailableMeets: jest.fn(async () => {}),
    refreshSelectedMeet: jest.fn(async () => {}),
    ...overrides,
  };
}

describe("clearCachedMeetData", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockPrefetchMeetData.mockReset();
    mockTrustedNow = null;
    mockAwaitServerClock.mockImplementation(async () => null);
    mockPrefetchMeetData.mockImplementation(async () => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    resetOfflineActivityForTests();
    await AsyncStorage.clear();
    mockIsNetworkAvailable.mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("reports an inconclusive check as a failure without claiming the device is offline", async () => {
    mockIsNetworkAvailable.mockResolvedValue(null);
    await seedDownloads();
    const d = deps();
    await expect(clearCachedMeetData(d)).rejects.toMatchObject({ _tag: "ConnectionUnconfirmed" });
    await expect(AsyncStorage.getItem(HISTORY_KEY)).resolves.toBe("blob");
    expect(d.refreshAvailableMeets).not.toHaveBeenCalled();
  });

  it("refuses offline without deleting any download", async () => {
    mockIsNetworkAvailable.mockResolvedValue(false);
    await seedDownloads();
    const d = deps();

    const outcome = await clearCachedMeetData(d);

    expect(outcome).toEqual({ status: "offline" });
    await expect(AsyncStorage.getItem(HISTORY_KEY)).resolves.toBe("blob");
    expect(d.refreshAvailableMeets).not.toHaveBeenCalled();
    expect(clearCacheToast(outcome).type).toBe("error");
  });

  it.each([null, false])("preserves data if connectivity changes to %s while waiting for the download snapshot", async (online) => {
    await seedDownloads();
    await markMeetExplicitlyDownloaded("Meet A" as never, true);
    const clock = deferred();
    mockAwaitServerClock.mockImplementationOnce(() => clock.promise);
    const actions = deps();
    const clearing = clearCachedMeetData(actions);
    try {
      await until(() => mockAwaitServerClock.mock.calls.length > 0);
      mockIsNetworkAvailable.mockResolvedValue(online);
    } finally {
      clock.resolve();
    }
    if (online === null) await expect(clearing).rejects.toMatchObject({ _tag: "ConnectionUnconfirmed" });
    else await expect(clearing).resolves.toEqual({ status: "offline" });
    expect(getOfflineActivity().bulk).toBeNull();
    await expect(AsyncStorage.getItem(HISTORY_KEY)).resolves.toBe("blob");
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([expect.objectContaining({ meet: "Meet A" })]);
    expect(actions.refreshAvailableMeets).not.toHaveBeenCalled();
  });

  it.each([
    ["a Refresh All", () => claimOfflineBulk("refresh")],
    ["a single meet download", () => claimOfflineItem("meet:Nationals")],
  ])("refuses while %s holds the offline lock", async (_label, claim) => {
    await seedDownloads();
    claim();
    const before = getOfflineActivity();

    const outcome = await clearCachedMeetData(deps());

    expect(outcome).toEqual({ status: "busy" });
    await expect(AsyncStorage.getItem(HISTORY_KEY)).resolves.toBe("blob");
    expect(getOfflineActivity()).toBe(before);
  });

  it("holds the delete lock for the whole run so no Refresh All can start mid-clear", async () => {
    await seedDownloads();
    const seen: (string | null)[] = [];
    const d = deps({
      refreshAvailableMeets: jest.fn(async () => {
        seen.push(getOfflineActivity().bulk);
        seen.push(claimOfflineBulk("refresh"));
      }),
    });

    const outcome = await clearCachedMeetData(d);

    expect(outcome).toEqual({ status: "cleared" });
    expect(seen).toEqual(["delete", "bulk-running"]);
    expect(getOfflineActivity().bulk).toBeNull();
  });

  it("clears everything, refreshes both, and reports success", async () => {
    await seedDownloads();
    await AsyncStorage.setItem(MEETS_LIST_CACHE_KEY, "[]");
    for (const key of BROWSE_CACHE_KEYS) await AsyncStorage.setItem(key, "{}");
    const order: string[] = [];
    const d = deps({
      refreshAvailableMeets: jest.fn(async () => {
        order.push("meets");
      }),
      refreshSelectedMeet: jest.fn(async () => {
        order.push("selected");
      }),
    });

    const outcome = await clearCachedMeetData(d);

    expect(outcome).toEqual({ status: "cleared" });
    await expect(AsyncStorage.getItem(HISTORY_KEY)).resolves.toBeNull();
    await expect(AsyncStorage.getItem(MEETS_LIST_CACHE_KEY)).resolves.toBeNull();
    for (const key of BROWSE_CACHE_KEYS) {
      await expect(AsyncStorage.getItem(key)).resolves.toBeNull();
    }
    expect(order).toEqual(["meets", "selected"]);
    expect(clearCacheToast(outcome).type).toBe("success");
  });

  it("re-downloads every downloaded meet and keeps it marked downloaded, before the selected meet", async () => {
    await markMeetExplicitlyDownloaded("Meet A" as never, true, { endDate: "2099-06-20" });
    await markMeetExplicitlyDownloaded("Meet B" as never, true, { endDate: "2099-07-01" });
    const order: string[] = [];
    mockPrefetchMeetData.mockImplementation(async (meet) => {
      order.push(`download:${meet}`);
    });
    const d = deps({
      refreshSelectedMeet: jest.fn(async () => {
        order.push("selected");
      }),
    });

    const outcome = await clearCachedMeetData(d);

    expect(outcome).toEqual({ status: "cleared" });
    expect(order).toEqual(["download:Meet A", "download:Meet B", "selected"]);
    expect(mockPrefetchMeetData).toHaveBeenCalledWith("Meet A", { forceHistoryRefresh: true });
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([
      { meet: "Meet A", endDate: "2099-06-20" },
      { meet: "Meet B", endDate: "2099-07-01" },
    ]);
  });

  it("waits for the server clock sample before deciding which downloads have ended", async () => {
    mockAwaitServerClock.mockImplementation(async () => {
      mockTrustedNow = new Date();
      return { skewMs: 0, sampledAt: Date.now() };
    });
    await markMeetExplicitlyDownloaded("Ended" as never, true, { endDate: "2020-01-01" });
    await markMeetExplicitlyDownloaded("Upcoming" as never, true, { endDate: "2099-06-20" });

    await clearCachedMeetData(deps());

    expect(mockAwaitServerClock).toHaveBeenCalled();
    expect(mockPrefetchMeetData.mock.calls.map(([meet]) => meet)).toEqual(["Upcoming"]);
  });

  it("keeps a postponed download using the current dates before clearing the list", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    const meet = makeMeet("Postponed");
    await markMeetExplicitlyDownloaded(meet.name, true, { endDate: "2026-05-31" });
    await setCachedMeets([meet]);

    await expect(clearCachedMeetData(deps())).resolves.toEqual({ status: "cleared" });
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: meet.name, endDate: meet.dates.end }]);
  });

  it("retains the last listing of a postponed download when a new list omits it during the clock wait", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    const meet = makeMeet("Postponed");
    await markMeetExplicitlyDownloaded(meet.name, true, { endDate: "2026-05-31" });
    await setCachedMeets([meet]);
    const clock = deferred();
    mockAwaitServerClock.mockImplementationOnce(() => clock.promise);
    const other = [makeMeet("Other")];
    let published = false;
    const clearing = clearCachedMeetData(deps({ currentMeets: () => published ? other : null }));
    try {
      await until(() => mockAwaitServerClock.mock.calls.length > 0);
      await flushPromises();
      await promised(withDownloadDates(other, meetsListSaved(other)));
      published = true;
    } finally {
      clock.resolve();
    }
    await expect(clearing).resolves.toEqual({ status: "cleared" });
    await clearExpiredDownloadedMeets();
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: meet.name, endDate: meet.dates.end }]);
  });

  it("starts tracking a saved meet before a listing can change during the registry read", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    const meet = makeMeet("Postponed");
    let visible = [makeEndedMeet(meet.name)];
    await markMeetExplicitlyDownloaded(meet.name, true, { endDate: visible[0]!.dates.end });
    const clock = deferred();
    mockAwaitServerClock.mockImplementationOnce(() => clock.promise);
    await whileFirstReads(
      () => expect(clearCachedMeetData(deps({ currentMeets: () => visible }))).resolves.toEqual({ status: "cleared" }),
      async () => {
        try {
          await until(() => mockAwaitServerClock.mock.calls.length > 0);
          for (const next of [[meet], [makeMeet("Other")]]) {
            await promised(withDownloadDates(next, meetsListSaved(next)));
            visible = next;
          }
        } finally {
          clock.resolve();
        }
      },
    );
    await clearExpiredDownloadedMeets();
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: meet.name, endDate: meet.dates.end }]);
  });

  it("keeps a postponement shown on screen when only the old dates made it to disk", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    const meet = makeMeet("Postponed");
    await markMeetExplicitlyDownloaded(meet.name, true, { endDate: meet.dates.end });
    await setCachedMeets([makeEndedMeet(meet.name)]);

    await expect(clearCachedMeetData(deps({ currentMeets: () => [meet] }))).resolves.toEqual({ status: "cleared" });
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: meet.name, endDate: meet.dates.end }]);
  });

  it("remembers a confirmed postponement through a refill that can neither clear nor refresh the old listing", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    const postponed = makeMeet("Postponed");
    const old = makeEndedMeet(postponed.name);
    await markMeetExplicitlyDownloaded(postponed.name, true, { endDate: old.dates.end });
    await setCachedMeets([old]);
    failNextWriteOf(MEETS_LIST_CACHE_KEY);
    await expect(promised(withDownloadDates([postponed], meetsListSaved([postponed])))).rejects.toThrow();
    const refilling = deps({ refreshAvailableMeets: () => Promise.reject(new Error("offline")) });
    await whileRemovalsFail([MEETS_LIST_CACHE_KEY], async () => {
      await expect(clearCachedMeetData(refilling)).resolves.toEqual({ status: "clear-incomplete", failed: 1 });
    });
    await clearExpiredDownloadedMeets();
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: postponed.name, endDate: postponed.dates.end }]);
  });

  it("leaves a postponed download untouched when reading the current dates fails", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    const meet = makeMeet("Postponed");
    await markMeetExplicitlyDownloaded(meet.name, true, { endDate: "2026-05-31" });
    await setCachedMeets([meet]);
    await seedDownloads();

    await whileReadFails(MEETS_LIST_CACHE_KEY, async () => {
      await expect(clearCachedMeetData(deps())).rejects.toThrow("disk");
    });
    await expect(AsyncStorage.getItem(HISTORY_KEY)).resolves.toBe("blob");
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: meet.name, endDate: "2026-05-31" }]);
    expect(getOfflineActivity().bulk).toBeNull();
  });

  it("restores a postponement from disk when the network lists only other meets", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    const meet = makeMeet("Postponed");
    await markMeetExplicitlyDownloaded(meet.name, true, { endDate: "2026-05-31" });
    await setCachedMeets([meet]);

    await expect(clearCachedMeetData(deps({ currentMeets: () => [makeMeet("Other")] }))).resolves.toEqual({ status: "cleared" });
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: meet.name, endDate: meet.dates.end }]);
  });

  it("keeps the saved postponement when the first live answer arrives during clearing and omits the meet", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    await markMeetExplicitlyDownloaded("Postponed", true, { endDate: "2026-07-03" });
    await setCachedMeets([makeEndedMeet("Postponed")]);
    let refreshed = false;
    const d = deps({
      currentMeets: () => refreshed ? [makeMeet("Other")] : null,
      refreshAvailableMeets: async () => { refreshed = true; },
    });
    await expect(clearCachedMeetData(d)).resolves.toEqual({ status: "cleared" });
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: "Postponed", endDate: "2026-07-03" }]);
  });

  it("uses each known network date even when the unreadable disk list leaves another meet uncertain", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    const live = makeMeet("Postponed");
    await markMeetExplicitlyDownloaded(live.name, true, { endDate: "2026-05-31" });
    await markMeetExplicitlyDownloaded("Missing", true, { endDate: "2026-05-31" });
    await markMeetExplicitlyDownloaded("Ended", true, { endDate: "2026-07-03" });
    await AsyncStorage.setItem(MEETS_LIST_CACHE_KEY, "{damaged");
    const d = deps({ currentMeets: () => [live, makeEndedMeet("Ended")] });

    await expect(clearCachedMeetData(d)).resolves.toEqual({ status: "cleared" });
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([
      { meet: live.name, endDate: live.dates.end },
      { meet: "Missing", endDate: "2026-05-31" },
    ]);
    await clearExpiredDownloadedMeets(d.currentMeets);
    expect((await getExplicitMeetDownloadEntries()).map(({ meet }) => meet)).toContain("Missing");
    await clearExpiredDownloadedMeets(() => [makeEndedMeet("Missing")]);
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: live.name, endDate: live.dates.end }]);
  });

  it("defers expiry of a restored download when another row in the old listing was damaged", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    const meet = makeMeet("Postponed");
    await markMeetExplicitlyDownloaded(meet.name, true, { endDate: "2026-05-31" });
    await AsyncStorage.setItem(MEETS_LIST_CACHE_KEY, JSON.stringify([meet, { name: "Damaged" }]));
    const other = [makeMeet("Other")];
    let refreshed = false;
    const d = deps({
      currentMeets: () => refreshed ? other : null,
      refreshAvailableMeets: async () => {
        await promised(withDownloadDates(other, meetsListSaved(other)));
        refreshed = true;
      },
    });
    await expect(clearCachedMeetData(d)).resolves.toEqual({ status: "cleared" });
    await clearExpiredDownloadedMeets(d.currentMeets);
    await clearExpiredDownloadedMeets();
    await expect(getExplicitMeetDownloadEntries()).resolves.toMatchObject([{ meet: meet.name }]);
  });

  it("rebuilds a damaged meet list without dropping a download based on obsolete dates", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    await markMeetExplicitlyDownloaded("Postponed", true, { endDate: "2026-05-31" });
    await AsyncStorage.setItem(MEETS_LIST_CACHE_KEY, "{damaged");

    await expect(clearCachedMeetData(deps())).resolves.toEqual({ status: "cleared" });
    expect(mockPrefetchMeetData).toHaveBeenCalledWith("Postponed", { forceHistoryRefresh: true });
  });

  it("restores a download with a now unknown end date instead of using its old date", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    const meet = makeMeet("Unscheduled");
    meet.dates.end = "";
    await markMeetExplicitlyDownloaded(meet.name, true, { endDate: "2026-05-31" });

    await expect(clearCachedMeetData(deps({ currentMeets: () => [meet] }))).resolves.toEqual({ status: "cleared" });
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: meet.name }]);
  });

  it("uses date changes published by the list refresh before restoring saved downloads", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    let visible = [makeEndedMeet("Postponed"), makeMeet("Moved Up")];
    for (const meet of visible) await markMeetExplicitlyDownloaded(meet.name, true, { endDate: meet.dates.end });
    const d = deps({
      currentMeets: () => visible,
      refreshAvailableMeets: async () => {
        visible = [makeMeet("Postponed"), makeEndedMeet("Moved Up")];
      },
    });

    await expect(clearCachedMeetData(d)).resolves.toEqual({ status: "cleared" });
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: "Postponed", endDate: "2026-06-22" }]);
  });

  it("records a postponement published while the download is in progress", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    let visible = [makeMeet("Postponed")];
    await markMeetExplicitlyDownloaded("Postponed", true, { endDate: "2026-06-22" });
    mockPrefetchMeetData.mockImplementation(async () => {
      visible = [{ ...makeMeet("Postponed"), dates: { start: "2026-08-20", end: "2026-08-22" } }];
    });

    await expect(clearCachedMeetData(deps({ currentMeets: () => visible }))).resolves.toEqual({ status: "cleared" });
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: "Postponed", endDate: "2026-08-22" }]);
  });

  it("restores a postponed meet when another listing omits it while the registry is cleared", async () => {
    mockTrustedNow = new Date("2026-06-20T12:00:00Z");
    let visible = [makeEndedMeet("Postponed")];
    await markMeetExplicitlyDownloaded("Postponed", true, { endDate: visible[0]!.dates.end });
    const d = deps({
      currentMeets: () => visible,
      refreshAvailableMeets: async () => {
        for (const name of ["Postponed", "Other"]) {
          visible = [makeMeet(name)];
          await promised(withDownloadDates(visible, meetsListSaved(visible)));
        }
      },
    });
    await expect(clearCachedMeetData(d)).resolves.toEqual({ status: "cleared" });
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: "Postponed", endDate: "2026-06-22" }]);
  });

  it("downloads an ended meet again while no server clock says it is over", async () => {
    await markMeetExplicitlyDownloaded("Ended" as never, true, { endDate: "2020-01-01" });
    await clearCachedMeetData(deps());
    expect(mockPrefetchMeetData.mock.calls.map(([meet]) => meet)).toEqual(["Ended"]);
  });

  it("counts a download that could not be recorded as failed, and still refreshes the selected meet", async () => {
    await markMeetExplicitlyDownloaded("Meet A" as never, true);
    mockPrefetchMeetData.mockImplementation(async () => failNextWriteOf("meetcal_explicit_meet_downloads"));
    const d = deps();

    await expect(clearCachedMeetData(d)).resolves.toEqual({ status: "downloads-failed", failed: ["Meet A"], notCleared: 0 });

    expect(d.refreshSelectedMeet).toHaveBeenCalledTimes(1);
  });

  it("releases the lock when a step throws something nobody expected", async () => {
    mockAwaitServerClock.mockRejectedValueOnce(new Error("bug"));
    await expect(clearCachedMeetData(deps())).rejects.toThrow("bug");
    expect(getOfflineActivity().bulk).toBeNull();
  });

  it("says which downloads could not be re-downloaded instead of reporting success", async () => {
    await markMeetExplicitlyDownloaded("Meet A" as never, true, { endDate: "2099-06-20" });
    await markMeetExplicitlyDownloaded("Meet B" as never, true, { endDate: "2099-07-01" });
    mockPrefetchMeetData.mockImplementation(async (meet) => {
      if (meet === "Meet B") throw new Error("timeout");
    });

    const outcome = await clearCachedMeetData(deps());

    expect(outcome).toEqual({ status: "downloads-failed", failed: ["Meet B"], notCleared: 0 });
    expect(clearCacheToast(outcome)).toEqual({
      type: "error",
      message:
        "Cache cleared, but an offline download could not be re-downloaded. Download it again from Offline Data.",
    });
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([
      { meet: "Meet A", endDate: "2099-06-20" },
    ]);
  });

  it("still re-downloads the offline downloads when the meets list refresh fails", async () => {
    await markMeetExplicitlyDownloaded("Meet A" as never, true, { endDate: "2099-06-20" });
    const error = new Error("timeout");
    const refreshSelectedMeet = jest.fn(async () => {});

    const outcome = await clearCachedMeetData(
      deps({ refreshAvailableMeets: jest.fn(async () => Promise.reject(error)), refreshSelectedMeet }),
    );

    expect(mockPrefetchMeetData).toHaveBeenCalledWith("Meet A", { forceHistoryRefresh: true });
    expect(refreshSelectedMeet).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ status: "refresh-failed", error });
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([
      { meet: "Meet A", endDate: "2099-06-20" },
    ]);
  });

  it("reports meets it could not clear instead of success", async () => {
    jest.replaceProperty(meetDataClears, "everyMeetCleared", Effect.succeed({ failed: 2 }));

    const outcome = await clearCachedMeetData(deps());

    expect(outcome).toEqual({ status: "clear-incomplete", failed: 2 });
    expect(clearCacheToast(outcome)).toEqual({
      type: "error",
      message: "Some cached meet data could not be cleared. Try Clear Cache again.",
    });
    expect(getOfflineActivity().bulk).toBeNull();
  });

  it.each([
    ["the package tags", [PACKAGE_ETAG_STORAGE_KEY]],
    ["the meets list", [MEETS_LIST_CACHE_KEY]],
    ["two browse caches", [BROWSE_CACHE_KEYS[0], BROWSE_CACHE_KEYS[1]]],
  ])("downloads everything again, and does not report success, when %s could not be cleared", async (_, stuck) => {
    for (const key of BROWSE_CACHE_KEYS) await AsyncStorage.setItem(key, "{}");
    await markMeetExplicitlyDownloaded("Meet A" as never, true);

    await whileRemovalsFail(stuck, async () => {
      await expect(clearCachedMeetData(deps())).resolves.toEqual({ status: "clear-incomplete", failed: stuck.length });
    });

    expect(mockPrefetchMeetData.mock.calls.map(([meet]) => meet)).toEqual(["Meet A"]);
    await expect(AsyncStorage.getItem(BROWSE_CACHE_KEYS[2])).resolves.toBeNull();
  });

  it("names a download that did not come back even when something else could not be cleared", async () => {
    await markMeetExplicitlyDownloaded("Meet A" as never, true);
    mockPrefetchMeetData.mockRejectedValue(new Error("timeout"));
    await whileRemovalsFail([BROWSE_CACHE_KEYS[0]], async () => {
      const outcome = await clearCachedMeetData(deps());
      expect(outcome).toEqual({ status: "downloads-failed", failed: ["Meet A"], notCleared: 1 });
      expect(clearCacheToast(outcome).message).toBe(
        "Some cached meet data could not be cleared, and an offline download could not be re-downloaded. Download it again from Offline Data.",
      );
    });
  });

  it.each(["{damaged", ""])("restores stored packages when the download list contains %j", async (damaged) => {
    await savePackageEtag("Meet A" as never, "v1");
    await AsyncStorage.setItem("meetcal_explicit_meet_downloads", damaged);

    await expect(clearCachedMeetData(deps())).resolves.toEqual({ status: "cleared" });

    expect(mockPrefetchMeetData.mock.calls.map(([meet]) => meet)).toEqual(["Meet A"]);
  });

  it("does not bring back an ended meet found while rebuilding a damaged list", async () => {
    mockTrustedNow = new Date("2026-12-25T12:00:00Z");
    await savePackageEtag("Ended" as never, "v1");
    await storeSchedule("Ended" as never, [{ date: "Saturday, June 20", fullDate: "2026-06-20", sessions: [] }]);
    await AsyncStorage.setItem("meetcal_explicit_meet_downloads", "{damaged");

    await clearCachedMeetData(deps());

    expect(mockPrefetchMeetData).not.toHaveBeenCalled();
  });

  it("counts every download as failed when the connection drops before they are downloaded again", async () => {
    await markMeetExplicitlyDownloaded("Meet A" as never, true);
    mockIsNetworkAvailable.mockResolvedValueOnce(true).mockResolvedValue(false);

    await expect(clearCachedMeetData(deps())).resolves.toEqual({ status: "downloads-failed", failed: ["Meet A"], notCleared: 0 });
    expect(mockPrefetchMeetData).not.toHaveBeenCalled();
  });

  it("checks the connection only once when nothing was downloaded", async () => {
    await clearCachedMeetData(deps());
    expect(mockIsNetworkAvailable).toHaveBeenCalledTimes(1);
  });

  it("reports the meets list's error when both refreshes fail", async () => {
    const error = new Error("list");
    const outcome = await clearCachedMeetData({
      refreshAvailableMeets: () => Promise.reject(error),
      refreshSelectedMeet: () => Promise.reject(new Error("selected")),
    });
    expect(outcome).toEqual({ status: "refresh-failed", error: expect.anything() });
    expect((outcome as { error: unknown }).error).toBe(error);
  });

  it("releases the lock and clears nothing when the list of downloads cannot be read", async () => {
    await seedDownloads();
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("disk"));

    await expect(clearCachedMeetData(deps())).rejects.toThrow("disk");

    expect(getOfflineActivity().bulk).toBeNull();
    await expect(AsyncStorage.getItem(HISTORY_KEY)).resolves.toBe("blob");
  });

  it.each(["refreshAvailableMeets", "refreshSelectedMeet"] as const)(
    "reports a failed %s instead of success and releases the lock",
    async (step) => {
      const error = new Error("network down");
      const outcome = await clearCachedMeetData(
        deps({ [step]: jest.fn(async () => Promise.reject(error)) }),
      );

      expect(outcome).toEqual({ status: "refresh-failed", error });
      expect(clearCacheToast(outcome).type).toBe("error");
      expect(getOfflineActivity().bulk).toBeNull();
    },
  );
});
