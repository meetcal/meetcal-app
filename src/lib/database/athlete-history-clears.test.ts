import AsyncStorage from "@react-native-async-storage/async-storage";
import { clearAllAthleteHistory } from "@/lib/database/athlete-history-clears";
import { clearAllMeetData, clearMeetData } from "@/lib/database/meet-data-clears";
import { clearExpiredDownloadedMeets } from "@/lib/database/downloaded-meet-expiry";
import { PACKAGE_ETAG_STORAGE_KEY } from "@/lib/database/package-etags";
import { getStoredAthleteBestsForNames, saveAthleteBestsBatch } from "@/lib/database/athlete-bests-store";
import { initStore } from "@/lib/database/offline-store-index";
import { normalizeAthleteName } from "@/lib/athletes";
import { clearStorage, isStored, removeStoredItem, storeItem, storedItem, storedKeys } from "@/test-support/stored";
import { findAthleteNamesWithoutHistory, getAllCachedLiftingResultsForAthlete, getMeetData, markHistorySynced, markMeetExplicitlyDownloaded, pruneOrphanedAthleteHistory, saveAthleteHistoryBatch, saveMeetAthletes, saveMeetLiftingResults, savePackageSnapshot, writePackageBestsSnapshot, writePendingHistory } from "@/test-support/promised";

const saveAthleteHistory = (name: string, results: Parameters<typeof saveAthleteHistoryBatch>[0][number]["results"]) =>
  saveAthleteHistoryBatch([{ name, results }]);

let mockTrustedNow: () => Date | null = () => new Date();

jest.mock("@/lib/api/server-clock", () => ({
  awaitServerClock: async () => null,
  getTrustedNow: () => mockTrustedNow(),
}));

describe("clearAllAthleteHistory", () => {
  beforeEach(async () => {
    clearStorage();
    await initStore();
  });

  const row = (overrides: Record<string, unknown> = {}) =>
    ({
      id: 1,
      event_id: "evt",
      meet: "Meet A",
      date: "2025-01-01",
      name: "Jane Doe",
      age: 25,
      body_weight: 65,
      snatch1: 90,
      snatch2: 95,
      snatch3: null,
      snatch_best: 95,
      cj1: 110,
      cj2: 115,
      cj3: null,
      cj_best: 115,
      total: 210,
      ...overrides,
    }) as any;

  it("removes every athlete history key without a read per athlete", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `Athlete ${i}`);
    for (const name of names) {
      await saveAthleteHistory(name, [row({ name })]);
    }

    jest.clearAllMocks();
    await clearAllAthleteHistory();

    expect(AsyncStorage.getAllKeys).toHaveBeenCalledTimes(1);
    expect(AsyncStorage.getItem).not.toHaveBeenCalled();
    const batches = jest.mocked(AsyncStorage.removeMany).mock.calls.filter(([keys]) => keys.some((key) => key.startsWith("meetcal_athlete_")));
    expect(batches).toHaveLength(1);

    const leftovers = (await AsyncStorage.getAllKeys()).filter((k) =>
      k.startsWith("meetcal_athlete_history_"),
    );
    expect(leftovers).toEqual([]);
  });

  it("forgets the history state, so a damaged record does not outlive Clear Cache", async () => {
    await markHistorySynced("Meet A");
    await writePendingHistory("Meet A", { names: ["Jane Doe"], since: Date.now() });

    await clearAllAthleteHistory();

    expect(storedKeys().filter((key) => key.startsWith("@meet_history_"))).toEqual([]);
  });

  it.each([
    ["the athletes' histories", "removeMany"],
    ["the package tags", "removeItem"],
  ] as const)("still forgets the history state when removing %s fails, and logs why", async (_, method) => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    await saveAthleteHistory("Jane Doe", [row()]);
    await markHistorySynced("Meet A");
    const disk = new Error("disk");
    jest.mocked(AsyncStorage[method]).mockRejectedValueOnce(disk);

    await clearAllAthleteHistory();

    expect(storedKeys().filter((key) => key.startsWith("@meet_history_"))).toEqual([]);
    expect(logged).toHaveBeenCalledWith("Error clearing athlete history:", disk);
    logged.mockRestore();
  });

  it("reaps chunk keys orphaned by an interrupted write", async () => {
    await saveAthleteHistory("Jane Doe", [row()]);
    storeItem("meetcal_athlete_history_jane doe__chunk_7", "orphan");
    removeStoredItem("meetcal_athlete_history_jane doe");

    await clearAllAthleteHistory();

    expect(
      (await AsyncStorage.getAllKeys()).filter((k) =>
        k.startsWith("meetcal_athlete_history_"),
      ),
    ).toEqual([]);
  });

  it("leaves meet-scoped lifting results alone", async () => {
    await saveMeetLiftingResults("Meet A", [row()]);
    await saveAthleteHistory("Jane Doe", [row()]);

    await clearAllAthleteHistory();

    expect(
      (await AsyncStorage.getAllKeys()).some((k) =>
        k.startsWith("meetcal_lifting_results_"),
      ),
    ).toBe(true);
  });

  it("forgets the year bests each meet's package came with", async () => {
    await writePackageBestsSnapshot("Meet A", { "Jane Doe": { snatch_best: 90, cj_best: 110, total: 200 } });
    await clearAllAthleteHistory();
    expect(storedKeys()).not.toContain("@meet_package_year_bests_v1");
  });

  it("drops the package validators that vouched for the deleted history", async () => {
    storeItem(PACKAGE_ETAG_STORAGE_KEY, JSON.stringify({ "Meet A": '"abc"' }));
    await saveAthleteHistory("Jane Doe", [row()]);

    await clearAllAthleteHistory();

    expect(isStored(PACKAGE_ETAG_STORAGE_KEY)).toBe(false);
  });

  it("checks manifests and their chunks in batches for missing history", async () => {
    await saveAthleteHistory("Jane Doe", [row()]);
    jest.clearAllMocks();

    await expect(
      findAthleteNamesWithoutHistory(["Jane Doe", "  jane   DOE ", "John Smith", ""]),
    ).resolves.toEqual(["John Smith"]);
    expect(AsyncStorage.getMany).toHaveBeenCalledTimes(2);
    expect(AsyncStorage.getItem).not.toHaveBeenCalled();
    await expect(findAthleteNamesWithoutHistory([])).resolves.toEqual([]);
  });
});

describe("athlete history pruning", () => {
  const HISTORY_PREFIX = "meetcal_athlete_history_";
  const BESTS_PREFIX = "meetcal_athlete_bests_";
  const row = (name: string) =>
    ({ id: 1, event_id: "evt", meet: "Meet A", date: "2025-01-01", name, total: 200 }) as any;
  const athlete = (meet: string, name: string) => ({
    memberId: `${meet}-${name}`,
    name,
    age: 25,
    club: "Club",
    gender: "Women",
    weightClass: "71kg",
    entryTotal: 200,
    adaptive: false,
  });
  const keysFor = (name: string) =>
    storedKeys().filter(
      (k) => k.startsWith(`${HISTORY_PREFIX}${name}`) || k === `${BESTS_PREFIX}${name}`,
    );

  beforeEach(async () => {
    clearStorage();
    await initStore();
  });

  it("drops the history of athletes only the expired meet held and keeps shared athletes", async () => {
    await saveMeetAthletes("Expired", [athlete("Expired", "Only Expired"), athlete("Expired", "Shared")] as never);
    await saveMeetAthletes("Kept", [athlete("Kept", "Shared"), athlete("Kept", "Only Kept")] as never);
    await saveAthleteHistoryBatch(
      ["Only Expired", "Shared", "Only Kept"].map((name) => ({ name, results: [row(name)] })),
    );
    await saveAthleteBestsBatch({
      "Only Expired": { snatch_best: 1, cj_best: 2, total: 3 },
      Shared: { snatch_best: 1, cj_best: 2, total: 3 },
    });
    await markMeetExplicitlyDownloaded("Expired" as never, true, { endDate: "2020-01-01" });
    await markMeetExplicitlyDownloaded("Kept" as never, true, { endDate: "2099-01-01" });

    await clearExpiredDownloadedMeets();

    expect(keysFor("only expired")).toEqual([]);
    expect(keysFor("shared").sort()).toEqual([
      `${BESTS_PREFIX}shared`,
      `${HISTORY_PREFIX}shared`,
      `${HISTORY_PREFIX}shared__chunk_0`,
    ]);
    expect(keysFor("only kept")).toHaveLength(2);
    await expect(getAllCachedLiftingResultsForAthlete("Shared")).resolves.toHaveLength(1);
    await expect(getMeetData("Kept" as never)).resolves.toMatchObject({
      athletes: [expect.objectContaining({ name: "Shared" }), expect.objectContaining({ name: "Only Kept" })],
    });
  });

  it("keeps the history of an athlete whose other meet is stored only as a package", async () => {
    await saveMeetAthletes("Cleared", [athlete("Cleared", "Shared"), athlete("Cleared", "Only Cleared")] as never);
    await saveAthleteHistoryBatch(["Shared", "Only Cleared"].map((name) => ({ name, results: [row(name)] })));
    await savePackageSnapshot("Packaged", { schedule: [], athletes: [athlete("Packaged", "Shared")] as never, etag: null, resultCount: 0, bestNames: [] }, 0);
    storeItem("meetcal_offline_store", JSON.stringify({ meets: { Cleared: { lastSyncTime: 1 } } }));

    await clearMeetData("Cleared" as never);

    expect(keysFor("shared")).toHaveLength(2);
    expect(keysFor("only cleared")).toEqual([]);
  });

  describe("when a stored meet cannot be read", () => {
    const KEPT_ROSTER = "meetcal_athletes_Kept";
    let logged: jest.SpyInstance;

    beforeEach(async () => {
      logged = jest.spyOn(console, "error").mockImplementation(() => {});
      jest.spyOn(console, "warn").mockImplementation(() => {});
      await saveMeetAthletes("Cleared", [athlete("Cleared", "Shared")] as never);
      await saveMeetAthletes("Kept", [athlete("Kept", "Shared")] as never);
      await saveAthleteHistory("Shared", [row("Shared")]);
    });

    afterEach(() => jest.restoreAllMocks());

    it.each([
      ["its roster is damaged", KEPT_ROSTER, "{damaged"],
      ["its roster is not a list", KEPT_ROSTER, "null"],
      ["a row of its roster is damaged", KEPT_ROSTER, '[{"name":null}]'],
      ["the index of meets is damaged", "meetcal_offline_store", "{damaged"],
    ])("clears the meet but keeps the histories the other one may need when %s", async (_, damagedKey, damaged) => {
      storeItem(damagedKey, damaged);
      await clearMeetData("Cleared" as never);

      expect(isStored("meetcal_athletes_Cleared")).toBe(false);
      expect(keysFor("shared")).toHaveLength(2);
    });

    it.each([
      ["its roster is damaged", KEPT_ROSTER],
      ["the index of meets is damaged", "meetcal_offline_store"],
    ])("prunes none of its histories as orphans when %s", async (_, damagedKey) => {
      removeStoredItem("meetcal_athletes_Cleared");
      storeItem(damagedKey, "{damaged");

      await expect(pruneOrphanedAthleteHistory()).resolves.toBe(0);
      expect(keysFor("shared")).toHaveLength(2);
    });

    it("clears the meet, keeps the histories and logs why when its roster read fails", async () => {
      const disk = new Error("disk");
      const getItem = jest.mocked(AsyncStorage.getItem);
      const read = getItem.getMockImplementation()!;
      getItem.mockImplementation((key) => (key === KEPT_ROSTER ? Promise.reject(disk) : read(key)));
      await clearMeetData("Cleared" as never);
      getItem.mockImplementation(read);

      expect(isStored("meetcal_athletes_Cleared")).toBe(false);
      expect(keysFor("shared")).toHaveLength(2);
      expect(logged).toHaveBeenCalledWith(
        "Kept a cleared meet's athlete histories; another meet's roster could not be read:",
        disk,
      );
    });
  });

  it("removes exclusive history in bounded removeMany batches", async () => {
    const names = Array.from({ length: 600 }, (_, i) => `Athlete ${i + 1}`);
    await saveMeetAthletes("Big", names.map((name) => athlete("Big", name)) as never);
    await saveAthleteHistoryBatch(names.map((name) => ({ name, results: [row(name)] })));
    jest.clearAllMocks();

    await clearMeetData("Big" as never);

    const removes = (AsyncStorage.removeMany as jest.Mock).mock.calls.map(([keys]) => keys.length);
    expect(Math.max(...removes)).toBeLessThanOrEqual(500);
    expect(storedKeys().filter((k) => k.startsWith(HISTORY_PREFIX))).toEqual([]);
  });

  it("does not read other rosters when the cleared meet's athletes have no history", async () => {
    await saveMeetAthletes("Browsed", [athlete("Browsed", "Nobody")] as never);
    await saveMeetAthletes("Downloaded", [athlete("Downloaded", "Somebody")] as never);
    await saveAthleteHistory("Somebody", [row("Somebody")]);
    jest.clearAllMocks();

    await clearMeetData("Browsed" as never);

    const rosterReads = (AsyncStorage.getItem as jest.Mock).mock.calls.filter(
      ([key]) => key === "meetcal_athletes_Downloaded",
    );
    expect(rosterReads).toHaveLength(0);
    expect(keysFor("somebody")).toHaveLength(2);
  });

  it("skips per-meet pruning when every meet is being cleared", async () => {
    await saveMeetAthletes("A", [athlete("A", "One")] as never);
    await saveMeetAthletes("B", [athlete("B", "Two")] as never);
    await saveAthleteHistoryBatch([{ name: "One", results: [row("One")] }, { name: "Two", results: [row("Two")] }]);
    jest.clearAllMocks();

    await clearAllMeetData();

    expect(keysFor("one")).toHaveLength(2);
    expect(keysFor("two")).toHaveLength(2);
  });

  it("prunes history of athletes on no stored roster, keeping the caller's names", async () => {
    await saveMeetAthletes("Kept", [athlete("Kept", "On Roster")] as never);
    await saveAthleteHistoryBatch(
      ["On Roster", "Orphan", "Incoming"].map((name) => ({ name, results: [row(name)] })),
    );
    await saveAthleteBestsBatch({ Orphan: { snatch_best: 1, cj_best: 2, total: 3 } });
    storeItem(`${HISTORY_PREFIX}orphan__chunk_3_g2`, "stale");
    jest.clearAllMocks();

    await expect(pruneOrphanedAthleteHistory({ keepNames: ["Incoming"] })).resolves.toBe(4);

    expect(keysFor("orphan")).toEqual([]);
    expect(keysFor("on roster")).toHaveLength(2);
    expect(keysFor("incoming")).toHaveLength(2);
    expect(AsyncStorage.getAllKeys).toHaveBeenCalledTimes(1);
  });

  it("prunes nothing, and does not reject, when it cannot tell what is stored", async () => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    const disk = new Error("disk");
    jest.mocked(AsyncStorage.getAllKeys).mockRejectedValueOnce(disk);

    await expect(pruneOrphanedAthleteHistory()).resolves.toBe(0);
    expect(logged).toHaveBeenCalledWith("Error pruning orphaned athlete history:", disk);
    logged.mockRestore();
  });

  it("returns 0 without reading rosters when no history is stored", async () => {
    await saveMeetAthletes("Kept", [athlete("Kept", "On Roster")] as never);
    jest.clearAllMocks();

    await expect(pruneOrphanedAthleteHistory()).resolves.toBe(0);

    expect(AsyncStorage.getItem).not.toHaveBeenCalled();
  });

  it("stores history and bests for one athlete under one key, whichever Unicode form is used (#268)", async () => {
    const nfc = "José Núñez".normalize("NFC");
    const nfd = nfc.normalize("NFD");
    await saveAthleteHistoryBatch([{ name: nfd, results: [row(nfd)] }]);
    await saveAthleteBestsBatch({ [nfd]: { snatch_best: 1, cj_best: 2, total: 3 } });

    await expect(findAthleteNamesWithoutHistory([nfc])).resolves.toEqual([]);
    await expect(getAllCachedLiftingResultsForAthlete(nfc)).resolves.toHaveLength(1);
    const bests = await getStoredAthleteBestsForNames([nfc]);
    expect(bests[nfc]?.bests).toEqual({ snatch_best: 1, cj_best: 2, total: 3 });
    expect(keysFor("josé núñez".normalize("NFC")).sort()).toEqual([
      `${BESTS_PREFIX}josé núñez`.normalize("NFC"),
      `${HISTORY_PREFIX}josé núñez`.normalize("NFC"),
      `${HISTORY_PREFIX}josé núñez__chunk_0`.normalize("NFC"),
    ]);
  });

  it("reads history and bests stored under a name's older, non-NFC key (#268)", async () => {
    const nfd = "José Núñez".normalize("NFD");
    const newKey = normalizeAthleteName(nfd);
    const oldKey = nfd.toLowerCase();
    expect(oldKey).not.toBe(newKey);
    await saveAthleteHistoryBatch([{ name: nfd, results: [row(nfd)] }]);
    await saveAthleteBestsBatch({ [nfd]: { snatch_best: 1, cj_best: 2, total: 3 } });
    for (const prefix of [HISTORY_PREFIX, BESTS_PREFIX]) {
      for (const key of storedKeys()) {
        if (!key.startsWith(`${prefix}${newKey}`)) continue;
        storeItem(`${prefix}${oldKey}${key.slice(`${prefix}${newKey}`.length)}`, storedItem(key)!);
        removeStoredItem(key);
      }
    }

    await expect(findAthleteNamesWithoutHistory([nfd, "Nobody"])).resolves.toEqual(["Nobody"]);
    await expect(getAllCachedLiftingResultsForAthlete(nfd)).resolves.toHaveLength(1);
    const bests = await getStoredAthleteBestsForNames([nfd]);
    expect(bests[nfd]?.bests).toEqual({ snatch_best: 1, cj_best: 2, total: 3 });
  });

  it("clears keys stored under a name's older, non-NFC key with the athlete (#268)", async () => {
    const nfc = "José Núñez".normalize("NFC");
    const oldKey = nfc.normalize("NFD").toLowerCase();
    await saveMeetAthletes("Browsed", [athlete("Browsed", nfc)] as never);
    storeItem(`${HISTORY_PREFIX}${oldKey}`, "old manifest");
    storeItem(`${HISTORY_PREFIX}${oldKey}__chunk_0`, "old chunk");
    storeItem(`${BESTS_PREFIX}${oldKey}`, "old bests");
    await saveAthleteHistoryBatch([{ name: nfc, results: [row(nfc)] }]);

    await clearMeetData("Browsed" as never);

    expect(
      storedKeys().filter(
        (k) => k.startsWith(HISTORY_PREFIX) || k.startsWith(BESTS_PREFIX),
      ),
    ).toEqual([]);
  });

  it("prunes the bests of athletes who have bests but no history", async () => {
    await saveMeetAthletes("Browsed", [athlete("Browsed", "Bests Only"), athlete("Browsed", "Shared")] as never);
    await saveMeetAthletes("Kept", [athlete("Kept", "Shared")] as never);
    await saveAthleteBestsBatch({
      "Bests Only": { snatch_best: 1, cj_best: 2, total: 3 },
      Shared: { snatch_best: 1, cj_best: 2, total: 3 },
      Orphan: { snatch_best: 1, cj_best: 2, total: 3 },
    });

    await clearMeetData("Browsed" as never);

    expect(keysFor("bests only")).toEqual([]);
    expect(keysFor("shared")).toEqual([`${BESTS_PREFIX}shared`]);

    await expect(pruneOrphanedAthleteHistory()).resolves.toBe(1);
    expect(keysFor("orphan")).toEqual([]);
    expect(keysFor("shared")).toEqual([`${BESTS_PREFIX}shared`]);
  });
});
