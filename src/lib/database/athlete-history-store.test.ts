import AsyncStorage from "@react-native-async-storage/async-storage";
import { rowsForRequest } from "@/lib/athlete-results-route";
import { deriveDownloadedBests, emptyBests } from "@/lib/year-bests";
import { offlineStoreReady } from "@/lib/database/offline-store-index";
import { promised } from "@/test-support/promising";
import type { AthleteMeetResult } from "@/data/types/athletes";
import { liftingResultsStorageKey } from "@/lib/database/offline-storage-keys";
import { clearStorage, failNextWriteOf, storeItem } from "@/test-support/stored";
import { findAthleteNamesWithoutHistory, getAllCachedLiftingResultsForAthlete, getAllCachedLiftingResultsForAthletes, markMeetScheduleVerified, saveAthleteHistoryBatch, saveMeetLiftingResults } from "@/test-support/promised";

const saveAthleteHistory = (name: string, results: Parameters<typeof saveAthleteHistoryBatch>[0][number]["results"]) =>
  saveAthleteHistoryBatch([{ name, results }]);

let mockTrustedNow: () => Date | null = () => new Date();

jest.mock("@/lib/api/server-clock", () => ({
  getTrustedNow: () => mockTrustedNow(),
}));

describe("getAllCachedLiftingResultsForAthletes", () => {
  const row = (overrides: Record<string, unknown>) =>
    ({
      id: 1,
      event_id: "evt",
      meet: "Meet A",
      date: "2026-01-01",
      name: "Jane Doe",
      age: 25,
      body_weight: 65,
      snatch1: 90,
      snatch2: null,
      snatch3: null,
      snatch_best: 90,
      cj1: 110,
      cj2: null,
      cj3: null,
      cj_best: 110,
      total: 200,
      ...overrides,
    }) as any;

  beforeEach(async () => {
    clearStorage();
    jest.clearAllMocks();
    await promised(offlineStoreReady);
  });

  it("aggregates a name across every cached meet, newest date first", async () => {
    await saveMeetLiftingResults("Meet A", [
      row({ event_id: "a", meet: "Meet A", date: "2025-03-01" }),
      row({ event_id: "a", meet: "Meet A", date: "2025-03-01", name: "Other Person" }),
    ]);
    await saveMeetLiftingResults("Meet B", [
      row({ event_id: "b", meet: "Meet B", date: "2026-05-01" }),
    ]);

    const byName = await getAllCachedLiftingResultsForAthletes(["Jane Doe"]);

    expect(byName["Jane Doe"]?.map((r) => r.date)).toEqual([
      "2026-05-01",
      "2025-03-01",
    ]);
  });

  it("matches cached meet rows in another Unicode form to the requested name (#268)", async () => {
    const nfc = "José Núñez".normalize("NFC");
    const nfd = nfc.normalize("NFD");
    await saveMeetLiftingResults("Meet A", [row({ event_id: "a", name: nfc })]);

    const byName = await getAllCachedLiftingResultsForAthletes([nfd]);

    expect(byName[nfd]).toHaveLength(1);
  });

  it("matches names case-insensitively and with whitespace normalization", async () => {
    await saveMeetLiftingResults("Meet A", [
      row({ event_id: "a", name: "  JANE   DOE " }),
      row({ event_id: "a", name: "jane doe" }),
    ]);

    const byName = await getAllCachedLiftingResultsForAthletes(["Jane Doe"]);

    expect(byName["Jane Doe"]).toHaveLength(2);
  });

  it("keeps namesakes and division rows distinct without guessing which membership owns them", async () => {
    const name = "Jane Doe";
    const first = row({ lifter_id: "a", age: "Open" });
    const second = row({ lifter_id: "b", age: "Open", cj_best: 120, total: 210 });
    const junior = row({ lifter_id: "a", age: "Junior" });
    await saveMeetLiftingResults("Meet A", [first, second, junior]);
    const cached = await getAllCachedLiftingResultsForAthlete(name);
    expect(cached).toHaveLength(3);
    expect(rowsForRequest(cached, { name, lifter: "a" }).map((r) => r.age)).toEqual(["Open", "Junior"]);
    expect(rowsForRequest(cached, { name, membership: "b" })).toEqual([]);
    expect(rowsForRequest(cached, { name })).toEqual([]);
    expect(deriveDownloadedBests(cached)).toEqual(emptyBests());
  });

  it("lists both results of one event once when two saved meets hold them", async () => {
    const pair = [row({ total: 143 }), row({ total: 251 })];
    await saveMeetLiftingResults("Meet A", pair);
    await saveMeetLiftingResults("Meet B", pair);
    const history = await getAllCachedLiftingResultsForAthlete("Jane Doe");
    expect(history).toMatchObject([{ total: 143 }, { total: 251 }]);
  });

  it("takes an event's rows from the meet whose results were saved last, so an older copy never joins a linked or corrected one", async () => {
    const saveAt = async (meet: string, day: number, rows: AthleteMeetResult[]) => {
      jest.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 8, day));
      await saveMeetLiftingResults(meet, rows);
    };
    const totals = async () => (await getAllCachedLiftingResultsForAthlete("Jane Doe")).map((r) => [r.total, r.lifter_id]);
    await saveAt("Meet A", 1, [row({ total: 143 }), row({ total: 251 })]);
    await saveAt("Meet B", 2, [row({ lifter_id: "10", total: 143 }), row({ lifter_id: "20", total: 251 })]);
    await markMeetScheduleVerified("Meet A", Date.UTC(2026, 8, 3));
    expect(await totals()).toEqual([[143, "10"], [251, "20"]]);
    await saveAt("Meet A", 4, [row({ total: 140 })]);
    expect(await totals()).toEqual([[140, undefined]]);
  });

  it("lists an event once when it was retitled between two saves", async () => {
    await saveMeetLiftingResults("Meet A", [row({ meet: "Riverbend Open 2026", total: 140 })]);
    await saveMeetLiftingResults("Meet B", [row({ meet: "Riverbend Open", total: 140 })]);
    expect(await getAllCachedLiftingResultsForAthlete("Jane Doe")).toHaveLength(1);
  });

  it("de-duplicates the same row cached under two meets", async () => {
    const shared = row({ event_id: "shared", meet: "Meet A", date: "2025-03-01" });
    await saveMeetLiftingResults("Meet A", [shared]);
    await saveMeetLiftingResults("Meet B", [shared]);

    const byName = await getAllCachedLiftingResultsForAthletes(["Jane Doe"]);

    expect(byName["Jane Doe"]).toHaveLength(1);
  });

  it("prefers the athlete's own history blob over the meet scan", async () => {
    await saveMeetLiftingResults("Meet A", [row({ date: "2020-01-01" })]);
    await saveAthleteHistory("Jane Doe", [
      row({ event_id: "hist", meet: "History Meet", date: "2026-09-01" }),
    ]);

    const byName = await getAllCachedLiftingResultsForAthletes(["Jane Doe"]);

    expect(byName["Jane Doe"]).toHaveLength(1);
    expect(byName["Jane Doe"]?.[0]?.meet).toBe("History Meet");
  });

  it("returns the same rows as the single-athlete helper", async () => {
    await saveMeetLiftingResults("Meet A", [
      row({ event_id: "a", date: "2025-03-01" }),
    ]);
    await saveMeetLiftingResults("Meet B", [
      row({ event_id: "b", meet: "Meet B", date: "2026-05-01" }),
      row({ event_id: "b", meet: "Meet B", name: "John Doe" }),
    ]);

    const batch = await getAllCachedLiftingResultsForAthletes([
      "Jane Doe",
      "John Doe",
      "Nobody At All",
    ]);

    await expect(
      getAllCachedLiftingResultsForAthlete("Jane Doe"),
    ).resolves.toEqual(batch["Jane Doe"]);
    await expect(
      getAllCachedLiftingResultsForAthlete("John Doe"),
    ).resolves.toEqual(batch["John Doe"]);
    expect(batch["Nobody At All"]).toEqual([]);
  });

  it("reads each meet's results blob once for the whole batch", async () => {
    await saveMeetLiftingResults("Meet A", [
      row({ event_id: "a", name: "Jane Doe" }),
      row({ event_id: "a", name: "John Doe" }),
      row({ event_id: "a", name: "Jo Doe" }),
    ]);
    await saveMeetLiftingResults("Meet B", [
      row({ event_id: "b", meet: "Meet B", name: "Jane Doe" }),
    ]);

    jest.clearAllMocks();
    await getAllCachedLiftingResultsForAthletes([
      "Jane Doe",
      "John Doe",
      "Jo Doe",
    ]);

    const manifestReads = (AsyncStorage.getItem as jest.Mock).mock.calls.filter(
      ([key]: [string]) =>
        typeof key === "string" &&
        key.startsWith("meetcal_lifting_results_") &&
        !key.includes("__chunk_"),
    );
    expect(manifestReads).toHaveLength(2);
  });

  it("returns an empty record for an empty name list without touching storage", async () => {
    jest.clearAllMocks();
    await expect(getAllCachedLiftingResultsForAthletes([])).resolves.toEqual({});
    expect(AsyncStorage.getItem).not.toHaveBeenCalled();
  });

  it("finds a history an older build stored under the decomposed spelling", async () => {
    const decomposed = "Jos\u00e9 N\u00fa\u00f1ez".normalize("NFD");
    storeItem(`meetcal_athlete_history_${decomposed.toLowerCase()}`, JSON.stringify([row({ name: decomposed })]));

    await expect(findAthleteNamesWithoutHistory([decomposed, "Ann One"])).resolves.toEqual(["Ann One"]);
    await expect(getAllCachedLiftingResultsForAthlete(decomposed)).resolves.toEqual([expect.objectContaining({ name: decomposed })]);
  });

  it("bounds the compressed data fetched at once and keeps one storage read in flight", async () => {
    const names = Array.from({ length: 15 }, (_, i) => `Athlete ${i}`);
    await saveAthleteHistoryBatch(names.map((name) => ({ name, results: [row({ name })] })));
    let reading = 0;
    let mostAtOnce = 0;
    const getMany = jest.mocked(AsyncStorage.getMany).mockClear();
    const read = getMany.getMockImplementation()!;
    getMany.mockImplementation(async (keys) => {
      reading += 1;
      mostAtOnce = Math.max(mostAtOnce, reading);
      const result = await read(keys);
      reading -= 1;
      return result;
    });

    const histories = await getAllCachedLiftingResultsForAthletes(names);
    getMany.mockImplementation(read);

    expect(names.map((name) => histories[name]?.[0]?.name)).toEqual(names);
    expect(Math.max(...getMany.mock.calls.map(([keys]) => keys.length))).toBeLessThan(names.length);
    expect(getMany.mock.calls.length).toBeLessThan(names.length);
    expect(mostAtOnce).toBe(1);
  });

  it("skips irrelevant meet chunks and uses the replacement's names after a save", async () => {
    await saveMeetLiftingResults("Meet A", [row({ name: "Ann One" })]);
    const reads = jest.mocked(AsyncStorage.getMany).mockClear();
    await expect(getAllCachedLiftingResultsForAthlete("Bea Two")).resolves.toEqual([]);
    expect(reads).not.toHaveBeenCalled();
    await saveMeetLiftingResults("Meet A", [row({ name: "Bea Two" })]);
    await expect(getAllCachedLiftingResultsForAthlete("BEA TWO")).resolves.toEqual([expect.objectContaining({ name: "Bea Two" })]);
  });

  it("reads a meet an older build saved without names, and skips its chunks once the same results are saved again", async () => {
    const results = [row({ name: "Ann One" })];
    await saveMeetLiftingResults("Meet A", results);
    const key = liftingResultsStorageKey("Meet A");
    const { meetNames, ...olderManifest } = JSON.parse((await AsyncStorage.getItem(key)) ?? "{}");
    expect(meetNames).toEqual(["ann one"]);
    await AsyncStorage.setItem(key, JSON.stringify(olderManifest));
    await expect(getAllCachedLiftingResultsForAthlete("Ann One")).resolves.toHaveLength(1);

    await saveMeetLiftingResults("Meet A", results);
    const reads = jest.mocked(AsyncStorage.getMany).mockClear();
    await expect(getAllCachedLiftingResultsForAthlete("Bea Two")).resolves.toEqual([]);
    expect(reads).not.toHaveBeenCalled();
    await expect(getAllCachedLiftingResultsForAthlete("Ann One")).resolves.toHaveLength(1);
  });

  describe("when storage fails", () => {
    const disk = new Error("disk I/O error");
    let logged: jest.SpyInstance;

    beforeEach(() => {
      logged = jest.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => logged.mockRestore());

    it("leaves out only the athlete whose history could not be read, without searching the meets for them", async () => {
      await saveMeetLiftingResults("Meet A", [row({ name: "Ann One" })]);
      await saveAthleteHistory("Bea Two", [row({ name: "Bea Two" })]);
      jest.mocked(AsyncStorage.getMany).mockRejectedValueOnce(disk);
      jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(disk);

      const byName = await getAllCachedLiftingResultsForAthletes(["Ann One", "Bea Two"]);

      expect(byName).toEqual({ "Ann One": [], "Bea Two": [expect.objectContaining({ name: "Bea Two" })] });
      expect(logged).toHaveBeenCalledWith("Error getting cached lifting results for athlete:", disk);
    });

    it.each([
      ["put in order", [row({ event_id: "a", date: 1 }), row({ event_id: "b", date: 2 })]],
      ["told apart", [row({ event_id: { toString: 1, valueOf: 1 } })]],
    ])("answers with nothing, not an error, when saved meet rows cannot be %s", async (_, damaged) => {
      await saveMeetLiftingResults("Meet A", damaged);
      await saveAthleteHistory("Bea Two", [row({ name: "Bea Two" })]);

      const byName = await getAllCachedLiftingResultsForAthletes(["Jane Doe", "Bea Two"]);

      expect(byName).toEqual({ "Jane Doe": [], "Bea Two": [expect.objectContaining({ name: "Bea Two" })] });
      expect(logged).toHaveBeenCalledWith("Error getting cached lifting results for athlete:", expect.any(TypeError));
    });

    it("reads a damaged history as none and logs what was wrong", async () => {
      storeItem("meetcal_athlete_history_jane doe", "{damaged");

      await expect(getAllCachedLiftingResultsForAthlete("Jane Doe")).resolves.toEqual([]);
      expect(logged).toHaveBeenCalledWith("Error reading stored lifting results:", expect.any(SyntaxError));
    });

    it("rejects a save with the storage's own error and logs it", async () => {
      failNextWriteOf("meetcal_athlete_history_");

      await expect(saveAthleteHistory("Jane Doe", [row({})])).rejects.toThrow("SQLITE_FULL");
      expect(logged).toHaveBeenCalledWith("Error saving athlete history:", expect.objectContaining({ message: "SQLITE_FULL" }));
    });

    it("logs why a save was refused when the rows did not stay stored", async () => {
      jest.mocked(AsyncStorage.setMany).mockResolvedValueOnce(undefined);

      const refusal = { name: "Error", message: "Chunk 0 failed to persist for meetcal_athlete_history_jane doe" };
      await expect(saveAthleteHistory("Jane Doe", [row({})])).rejects.toMatchObject(refusal);
      expect(logged).toHaveBeenCalledWith("Error saving athlete history:", expect.objectContaining(refusal));
    });
  });
});
