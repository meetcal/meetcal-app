import * as Effect from "effect/Effect";
import { bestsKey } from "@/lib/athletes";
import { bestsLoaded, storedBestsFor } from "@/lib/athlete-bests";
import { meetPackageIngested } from "@/lib/database/meet-package-ingest";
import { PACKAGE_MEET, athleteRow } from "@/test-support/wire-rows";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { clearAllAthleteHistory } from "@/lib/database/athlete-history-clears";
import { athleteBestsSaved, ATHLETE_BESTS_RECHECK_TTL_MS, ATHLETE_BESTS_TTL_MS, isAthleteBestsFresh, recallBests, storedAthleteBests } from "@/lib/database/athlete-bests-store";
import { clearStorage, failNextWriteOf, isStored, storeItem, storedKeys } from "@/test-support/stored";
import { getStoredAthleteBestsForNames, saveAthleteBestsBatch } from "@/test-support/promised";

let mockTrustedNow: () => Date | null = () => new Date();

jest.mock("@/lib/api/server-clock", () => ({
  getTrustedNow: () => mockTrustedNow(),
}));

describe("cached athlete bests", () => {
  const NOW = Date.UTC(2026, 5, 20, 12);

  beforeEach(() => {
    clearStorage();
  });

  it("round-trips bests under the normalized name and skips blank names", async () => {
    await saveAthleteBestsBatch(
      {
        "  Jane   Doe ": { snatch_best: 90, cj_best: 110, total: 200 },
        "   ": { snatch_best: 1, cj_best: 1, total: 2 },
      },
      NOW,
    );

    const [written] = (AsyncStorage.setMany as jest.Mock).mock.lastCall;
    expect(Object.keys(written)).toEqual([expect.stringContaining("jane doe")]);
    await expect(getStoredAthleteBestsForNames(["jane doe", "Nobody"], NOW)).resolves.toEqual({
      "jane doe": {
        bests: { snatch_best: 90, cj_best: 110, total: 200 },
        fetchedAt: NOW,
        isFresh: true,
      },
    });
  });

  it("expires real bests after a week and \"no results\" after a day", async () => {
    await saveAthleteBestsBatch(
      {
        Lifter: { snatch_best: 90, cj_best: 110, total: 200 },
        Newcomer: { snatch_best: null, cj_best: null, total: null },
      },
      NOW,
    );

    const at = async (now: number) => {
      const stored = await getStoredAthleteBestsForNames(["Lifter", "Newcomer"], now);
      return { lifter: stored.Lifter?.isFresh, newcomer: stored.Newcomer?.isFresh };
    };
    await expect(at(NOW + ATHLETE_BESTS_RECHECK_TTL_MS - 1)).resolves.toEqual({
      lifter: true,
      newcomer: true,
    });
    await expect(at(NOW + ATHLETE_BESTS_RECHECK_TTL_MS)).resolves.toEqual({
      lifter: true,
      newcomer: false,
    });
    await expect(at(NOW + ATHLETE_BESTS_TTL_MS)).resolves.toEqual({
      lifter: false,
      newcomer: false,
    });
    const expired = await getStoredAthleteBestsForNames(["Lifter"], NOW + ATHLETE_BESTS_TTL_MS);
    expect(expired.Lifter?.bests).toEqual({ snatch_best: 90, cj_best: 110, total: 200 });
  });

  it("reads an entry stored before bests carried a time as always stale", async () => {
    storeItem(
      "meetcal_athlete_bests_jane doe",
      JSON.stringify({ snatch_best: null, cj_best: null, total: null }),
    );
    storeItem(
      "meetcal_athlete_bests_john roe",
      JSON.stringify({ snatch_best: 80, cj_best: 100, total: 180 }),
    );

    await expect(getStoredAthleteBestsForNames(["Jane Doe", "John Roe"], NOW)).resolves.toEqual({
      "Jane Doe": {
        bests: { snatch_best: null, cj_best: null, total: null },
        fetchedAt: 0,
        isFresh: false,
        legacy: true,
      },
      "John Roe": {
        bests: { snatch_best: 80, cj_best: 100, total: 180 },
        fetchedAt: 0,
        isFresh: false,
        legacy: true,
      },
    });
  });

  it("never displays a pre-upgrade aggregate that could mix athletes under the same name", async () => {
    const mixed = { snatch_best: 120, cj_best: 155, total: 270 };
    storeItem("meetcal_athlete_bests_unversioned", JSON.stringify(mixed));
    storeItem("meetcal_athlete_bests_upgrade", JSON.stringify({ v: 2, fetchedAt: Date.now(), bests: mixed }));
    expect(await getStoredAthleteBestsForNames(["Upgrade"])).toEqual({});
    const empty = { snatch_best: null, cj_best: null, total: null };
    expect(await Effect.runPromise(storedBestsFor([{ name: "Upgrade" }, { name: "Unversioned" }]))).toEqual({ Upgrade: empty, Unversioned: empty });
  });

  it("a package zero replaces both disk and memory while leaving a latest-result lookup possible", async () => {
    const name = "Shared Athlete";
    const earlier = { snatch_best: 110, cj_best: 140, total: 250 };
    await saveAthleteBestsBatch({ [name]: earlier });
    expect(await Effect.runPromise(bestsLoaded([{ name }]))).toEqual({ [name]: earlier });
    await Effect.runPromise(meetPackageIngested(PACKAGE_MEET.name, {
      etag: "package", package: {
        meet: PACKAGE_MEET, schedule: [], athletes: [{ ...athleteRow, name }], meet_results: [],
        year_bests_by_name: { [name.toUpperCase()]: { best_snatch: 0, best_cj: 0, best_total: 0 } },
      },
    }, 0));
    expect(await getStoredAthleteBestsForNames([name])).toMatchObject({
      [name]: { bests: { snatch_best: null, cj_best: null, total: null }, isFresh: false },
    });
    expect(recallBests({ name })).toBeNull();
    const fresh = { snatch_best: 75, cj_best: 95, total: 170 };
    await saveAthleteBestsBatch({ [name]: fresh });
    expect(await Effect.runPromise(bestsLoaded([{ name }]))).toEqual({ [name]: fresh });
  });

  describe("of a lifter with a membership number", () => {
    const name = "Shared Athlete";
    const owner = { name, memberId: "111111" };
    const bests = { snatch_best: 90, cj_best: 110, total: 200 };
    const newer = { snatch_best: 95, cj_best: 115, total: 210 };
    const none = { snatch_best: null, cj_best: null, total: null };
    const read = async (now: number) => (await Effect.runPromise(storedAthleteBests([owner], now)))[bestsKey(owner)];
    const save = (...args: Parameters<typeof athleteBestsSaved>) => Effect.runPromise(athleteBestsSaved(...args));

    it("rechecks their own bests daily, and those the name shares weekly", async () => {
      await save([{ owner, bests, own: true }], "history", NOW);
      await expect(read(NOW + ATHLETE_BESTS_RECHECK_TTL_MS - 1)).resolves.toMatchObject({ bests, isFresh: true });
      await expect(read(NOW + ATHLETE_BESTS_RECHECK_TTL_MS)).resolves.toMatchObject({ bests, isFresh: false });
      await save([{ owner, bests }], "history", NOW);
      await expect(read(NOW + ATHLETE_BESTS_TTL_MS - 1)).resolves.toMatchObject({ bests, isFresh: true });
    });

    it("follows the name's newer bests only while it shares them, until it is time to check again", async () => {
      await save([{ owner, bests }], "history", NOW);
      await save([{ owner: { name }, bests: newer }], "package", NOW + 1);
      await expect(read(NOW + 2)).resolves.toMatchObject({ bests: newer, isFresh: true });
      await expect(read(NOW + ATHLETE_BESTS_TTL_MS)).resolves.toMatchObject({ bests: newer, isFresh: false });
      await save([{ owner, bests, own: true }], "history", NOW);
      await expect(read(NOW + 2)).resolves.toMatchObject({ bests, isFresh: true });
    });

    it.each(["package", "lookup"] as const)("asks again, showing their last known bests, once a %s says the name has none", async (source) => {
      await save([{ owner, bests }], "lookup", NOW);
      await save([{ owner: { name }, bests: none }], source, NOW + 1);
      await expect(read(NOW + 2)).resolves.toMatchObject({ bests, isFresh: false });
      await save([{ owner, bests: newer, own: true }], "lookup", NOW + 2);
      await expect(read(NOW + 3)).resolves.toMatchObject({ bests: newer, isFresh: true });
    });
  });

  it("does not hand a namesake's new bests to a lifter who had none", async () => {
    const owner = { name: "Shared Athlete", memberId: "222222" };
    const none = { snatch_best: null, cj_best: null, total: null };
    await Effect.runPromise(athleteBestsSaved([{ owner, bests: none }], "lookup", NOW));
    await Effect.runPromise(athleteBestsSaved([{ owner: { name: owner.name }, bests: { snatch_best: 90, cj_best: 110, total: 200 } }], "package", NOW + 1));
    const stored = await Effect.runPromise(storedAthleteBests([owner], NOW + 2));
    expect(stored[bestsKey(owner)]).toMatchObject({ bests: none, isFresh: false });
  });

  it("treats a fetch time in the future (clock moved back) as stale", () => {
    const bests = { snatch_best: 90, cj_best: 110, total: 200 };
    expect(isAthleteBestsFresh({ bests, fetchedAt: NOW + 60_000 }, NOW)).toBe(false);
    expect(isAthleteBestsFresh({ bests, fetchedAt: NOW }, NOW)).toBe(true);
    expect(isAthleteBestsFresh({ bests, fetchedAt: 0 }, NOW)).toBe(false);
  });

  it("reads corrupt or mistyped blobs as missing or null, never as numbers", async () => {
    await saveAthleteBestsBatch({ "Jane Doe": { snatch_best: 90, cj_best: 110, total: 200 } }, NOW);
    const key = storedKeys().find((k) => k.includes("jane doe"))!;

    storeItem(key, "{truncated");
    await expect(getStoredAthleteBestsForNames(["Jane Doe"], NOW)).resolves.toEqual({});

    storeItem(
      key,
      JSON.stringify({ v: 3, fetchedAt: NOW, bests: { snatch_best: "90", cj_best: null, total: 200 } }),
    );
    await expect(getStoredAthleteBestsForNames(["Jane Doe"], NOW)).resolves.toEqual({
      "Jane Doe": {
        bests: { snatch_best: null, cj_best: null, total: 200 },
        fetchedAt: NOW,
        isFresh: true,
      },
    });

    storeItem(key, JSON.stringify({ v: 3, fetchedAt: "yesterday", bests: null }));
    await expect(getStoredAthleteBestsForNames(["Jane Doe"], NOW)).resolves.toEqual({});
  });

  it("writes a roster-sized bests map in bounded setMany batches", async () => {
    const setMany = AsyncStorage.setMany as jest.Mock;
    setMany.mockClear();
    const bests = Object.fromEntries(
      Array.from({ length: 1201 }, (_, i) => [
        `Athlete ${i}`,
        { snatch_best: 90, cj_best: 110, total: 200 },
      ]),
    );

    await saveAthleteBestsBatch(bests, NOW);

    expect(setMany.mock.calls.map(([entries]) => Object.keys(entries).length)).toEqual([
      500, 500, 201,
    ]);
    await expect(getStoredAthleteBestsForNames(["Athlete 1200"], NOW)).resolves.toEqual({
      "Athlete 1200": {
        bests: { snatch_best: 90, cj_best: 110, total: 200 },
        fetchedAt: NOW,
        isFresh: true,
      },
    });
  });

  it("reads a roster-sized name list in bounded getMany batches", async () => {
    const getMany = AsyncStorage.getMany as jest.Mock;
    getMany.mockClear();
    const names = Array.from({ length: 1201 }, (_, i) => `Athlete ${i}`);

    await getStoredAthleteBestsForNames(names, NOW);

    expect(getMany.mock.calls.map(([keys]) => keys.length)).toEqual([500, 500, 201]);
  });

  it("does not write at all for an empty map", async () => {
    const setMany = AsyncStorage.setMany as jest.Mock;
    setMany.mockClear();
    await saveAthleteBestsBatch({});
    expect(setMany).not.toHaveBeenCalled();
  });

  it("returns an empty record when storage is unavailable", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    (AsyncStorage.getMany as jest.Mock).mockRejectedValueOnce(new Error("storage unavailable"));
    await expect(getStoredAthleteBestsForNames(["Jane Doe"])).resolves.toEqual({});
  });

  it("rejects a save with the storage's own error and logs it", async () => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    failNextWriteOf("meetcal_athlete_bests_");
    const full = expect.objectContaining({ message: "SQLITE_FULL" });

    await expect(saveAthleteBestsBatch({ "Jane Doe": { snatch_best: 90, cj_best: 110, total: 200 } }, NOW)).rejects.toEqual(full);
    expect(logged).toHaveBeenCalledWith("Error saving athlete bests:", full);
    logged.mockRestore();
  });

  it("finds bests an older build stored under the decomposed spelling", async () => {
    const decomposed = "Jos\u00e9 N\u00fa\u00f1ez".normalize("NFD");
    storeItem(`meetcal_athlete_bests_${decomposed.toLowerCase()}`, JSON.stringify({ total: 200 }));

    await expect(getStoredAthleteBestsForNames([decomposed], NOW)).resolves.toEqual({ [decomposed]: expect.objectContaining({ isFresh: false }) });
  });

  it("is removed by clearAllAthleteHistory along with the history", async () => {
    await saveAthleteBestsBatch({ "Jane Doe": { snatch_best: 90, cj_best: 110, total: 200 } }, NOW);
    storeItem("meetcal_schedule_Meet A", "[]");

    await clearAllAthleteHistory();

    expect(
      storedKeys().filter((k) => k.startsWith("meetcal_athlete_bests_")),
    ).toEqual([]);
    expect(isStored("meetcal_schedule_Meet A")).toBe(true);
  });
});
