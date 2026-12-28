import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import type { AthleteBests, AthleteMeetResult, LiftResult } from "@/data/types/athletes";
import type { BestsOwner } from "@/lib/athletes";
import type { SavedBests } from "@/lib/database/athlete-bests-store";
import { promised } from "@/test-support/promising";
import { compareStartListAthletes } from "@/lib/start-list-utils";
import { itemAt } from "@/test-support/checked-access";
import { bestsByOwner } from "@/test-support/athlete-bests";
import { flushPromises } from "@/test-support/async";

const mockBug = new TypeError("not a function");
const mockAttempted = <A,>(work: () => Promise<A>) =>
  jest.requireActual<typeof import("effect/Effect")>("effect/Effect").catch(
    jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(work),
    (failure) =>
      failure.cause === mockBug
        ? jest.requireActual<typeof import("effect/Effect")>("effect/Effect").die(mockBug)
        : jest.requireActual<typeof import("effect/Effect")>("effect/Effect").fail(failure),
  );
const mockFetchApiYearBestsByNames = jest.fn();
const mockLatestRows = jest.fn();

jest.mock("@/lib/api/results-api", () => ({
  SMALL_ROWS_NAMES_CHUNK_SIZE: jest.requireActual("@/lib/api/results-api").SMALL_ROWS_NAMES_CHUNK_SIZE,
  yearBestsOf: (athletes: BestsOwner[], cutoffDate?: string, options?: { latestWhenEmpty?: boolean }) =>
    mockAttempted(() =>
      jest
        .requireActual("@/test-support/latest-bests")
        .answerBestsOrLatest(athletes.map(({ name }) => name), cutoffDate, options, mockFetchApiYearBestsByNames, mockLatestRows),
    ),
}));

const mockGetAllCachedLiftingResultsForAthletes = jest.fn();
const mockGetStoredAthleteBestsForNames = jest.fn();
const mockSaveAthleteBestsBatch = jest.fn();

jest.mock("@/lib/database/athlete-history-store", () => ({
  cachedResults: (...args: any[]) => mockAttempted(() => mockGetAllCachedLiftingResultsForAthletes(...args)),
}));
jest.mock("@/lib/database/athlete-bests-store", () => ({
  ...jest.requireActual("@/lib/database/athlete-bests-store"),
  storedAthleteBests: (athletes: BestsOwner[]) => mockAttempted(() => mockGetStoredAthleteBestsForNames(athletes.map(({ name }) => name))),
  athleteBestsSaved: (saved: SavedBests[], source: string) =>
    mockAttempted(() => mockSaveAthleteBestsBatch(Object.fromEntries(saved.map(({ owner, bests: kept }) => [owner.name, kept])), source)),
}));

function answerWindow(bests: { bestSnatch: number; bestCJ: number; bestTotal: number }) {
  mockFetchApiYearBestsByNames.mockImplementation(async (names: string[]) =>
    Object.fromEntries(names.map((name) => [name, bests])),
  );
}

function storedBests(
  bests: { snatch_best: number | null; cj_best: number | null; total: number | null },
  isFresh: boolean,
) {
  return { bests, fetchedAt: isFresh ? Date.now() : 0, isFresh };
}

function liftRow(overrides: Partial<AthleteMeetResult>): AthleteMeetResult {
  return {
    event_id: "e",
    meet: "Meet",
    date: "2023-01-01",
    name: "Athlete",
    age: 25,
    body_weight: 80,
    snatch1: null,
    snatch2: null,
    snatch3: null,
    snatch_best: null,
    cj1: null,
    cj2: null,
    cj3: null,
    cj_best: null,
    total: null,
    ...overrides,
  };
}

type ShownBests = Record<string, AthleteBests>;

const named = (names: readonly string[]): BestsOwner[] => names.map((name) => ({ name }));

const loadingBests = ({ bestsLoaded, storedBestsFor }: typeof import("@/lib/athlete-bests")) => ({
  loadBests: (names: readonly string[], { onDownloaded }: { onDownloaded?: (bests: ShownBests) => void } = {}) =>
    promised(bestsLoaded(named(names), onDownloaded && ((found) => Effect.sync(() => onDownloaded(found))))),
  readStoredBests: (names: readonly string[]) => promised(storedBestsFor(named(names))),
  preloadYearBests: (names: readonly string[]) => void Effect.runFork(Effect.ignore(bestsLoaded(named(names)))),
  startLoading: (names: readonly string[]) => jest.requireActual<typeof Effect>("effect/Effect").runFork(bestsLoaded(named(names))),
});

let athleteBests: ReturnType<typeof loadingBests>;

const bests = (snatch: number, cj: number, total: number): AthleteBests => ({
  snatch_best: snatch || null,
  cj_best: cj || null,
  total: total || null,
});

const bestsOf = async (name: string) => (await athleteBests.loadBests([name]))[name];

beforeEach(() => {
  jest.clearAllMocks();
  jest.resetModules();
  mockGetStoredAthleteBestsForNames.mockResolvedValue({});
  mockGetAllCachedLiftingResultsForAthletes.mockResolvedValue({});
  mockSaveAthleteBestsBatch.mockResolvedValue(undefined);
  mockLatestRows.mockResolvedValue([]);
  athleteBests = loadingBests(require("@/lib/athlete-bests"));
});

describe("loadBests for one athlete", () => {
  it("returns and persists windowed bests when the athlete has recent results", async () => {
    answerWindow({ bestSnatch: 100, bestCJ: 120, bestTotal: 220 });

    const result = await bestsOf("Recent Athlete");

    expect(result).toEqual(bests(100, 120, 220));
    expect(mockLatestRows).not.toHaveBeenCalled();
    expect(mockSaveAthleteBestsBatch).toHaveBeenCalledWith({
      "Recent Athlete": { snatch_best: 100, cj_best: 120, total: 220 },
    }, "lookup");
  });

  it("falls back to the MOST RECENT meet only (not career bests) for a stale athlete", async () => {
    answerWindow({ bestSnatch: 0, bestCJ: 0, bestTotal: 0 });
    mockLatestRows.mockResolvedValue([
      liftRow({
        name: "Stale Athlete",
        meet: "Old Big Meet",
        date: "2019-01-01",
        snatch_best: 200,
        cj_best: 240,
        total: 440,
      }),
      liftRow({
        name: "Stale Athlete",
        meet: "Recent Small Meet",
        date: "2022-06-01",
        snatch_best: 100,
        cj_best: 120,
        total: 220,
      }),
    ]);

    const result = await bestsOf("Stale Athlete");

    expect(result).toEqual(bests(100, 120, 220));
    expect(mockLatestRows).toHaveBeenCalledTimes(1);
    expect(mockLatestRows).toHaveBeenCalledWith(["Stale Athlete"]);
    expect(mockSaveAthleteBestsBatch).toHaveBeenCalledWith({
      "Stale Athlete": { snatch_best: 100, cj_best: 120, total: 220 },
    }, "lookup");
  });

  it("answers no bests for a never-competed athlete and stores the API's \"no results\"", async () => {
    answerWindow({ bestSnatch: 0, bestCJ: 0, bestTotal: 0 });
    mockLatestRows.mockResolvedValue([]);

    const result = await bestsOf("Never Competed");

    expect(result).toEqual(bests(0, 0, 0));
    expect(mockSaveAthleteBestsBatch).toHaveBeenCalledWith({
      "Never Competed": { snatch_best: null, cj_best: null, total: null },
    }, "lookup");
  });

  it("trusts a fresh stored \"no results\" without fetching", async () => {
    mockGetStoredAthleteBestsForNames.mockResolvedValue({
      Newcomer: storedBests({ snatch_best: null, cj_best: null, total: null }, true),
    });

    const result = await bestsOf("Newcomer");

    expect(result).toEqual(bests(0, 0, 0));
    expect(mockFetchApiYearBestsByNames).not.toHaveBeenCalled();
  });

  it("re-resolves a stale stored all-null row via fetch", async () => {
    mockGetStoredAthleteBestsForNames.mockResolvedValue({
      "Null Row Athlete": storedBests({ snatch_best: null, cj_best: null, total: null }, false),
    });
    answerWindow({ bestSnatch: 90, bestCJ: 110, bestTotal: 200 });

    const result = await bestsOf("Null Row Athlete");

    expect(result).toEqual(bests(90, 110, 200));
    expect(mockFetchApiYearBestsByNames).toHaveBeenCalledTimes(1);
  });

  it("returns a fresh stored real bests row without fetching", async () => {
    mockGetStoredAthleteBestsForNames.mockResolvedValue({
      "Cached Athlete": storedBests({ snatch_best: 80, cj_best: 100, total: 180 }, true),
    });

    const result = await bestsOf("Cached Athlete");

    expect(result).toEqual(bests(80, 100, 180));
    expect(mockFetchApiYearBestsByNames).not.toHaveBeenCalled();
  });

  it("rejects, and stores nothing, when the request fails and nothing is stored or downloaded", async () => {
    mockFetchApiYearBestsByNames.mockRejectedValue(new Error("network down"));

    await expect(bestsOf("Erroring Athlete")).rejects.toThrow("network down");
    expect(mockSaveAthleteBestsBatch).not.toHaveBeenCalled();
  });

  it("still answers when storing the bests fails", async () => {
    const warning = jest.spyOn(console, "warn").mockImplementation(() => {});
    answerWindow({ bestSnatch: 90, bestCJ: 110, bestTotal: 200 });
    mockSaveAthleteBestsBatch.mockRejectedValue(new Error("SQLITE_FULL"));

    await expect(bestsOf("Athlete A")).resolves.toEqual(bests(90, 110, 200));
    warning.mockRestore();
  });

  it("serves a stale stored answer when the lookup fails, and stores nothing", async () => {
    mockGetStoredAthleteBestsForNames.mockResolvedValue({
      "Old Athlete": storedBests({ snatch_best: 80, cj_best: 100, total: 180 }, false),
    });
    mockFetchApiYearBestsByNames.mockRejectedValue(new Error("offline"));

    const result = await bestsOf("Old Athlete");

    expect(result).toEqual(bests(80, 100, 180));
    expect(mockSaveAthleteBestsBatch).not.toHaveBeenCalled();
  });

  it("prefers downloaded results to a stale stored \"no results\" when the lookup fails", async () => {
    mockGetStoredAthleteBestsForNames.mockResolvedValue({
      Newcomer: storedBests({ snatch_best: null, cj_best: null, total: null }, false),
    });
    mockFetchApiYearBestsByNames.mockRejectedValue(new Error("offline"));
    mockGetAllCachedLiftingResultsForAthletes.mockResolvedValue({
      Newcomer: [liftRow({ date: "2099-01-01", snatch_best: 60, cj_best: 80, total: 140 })],
    });

    await expect(bestsOf("Newcomer")).resolves.toEqual(bests(60, 80, 140));
  });

  it("does not store an offline fallback derived from downloaded meets", async () => {
    mockFetchApiYearBestsByNames.mockRejectedValue(new Error("offline"));
    mockGetAllCachedLiftingResultsForAthletes.mockResolvedValue({
      "Offline Athlete": [liftRow({ date: "2099-01-01", snatch_best: 100, cj_best: 120, total: 220 })],
    });

    const result = await bestsOf("Offline Athlete");

    expect(result).toEqual(bests(100, 120, 220));
    expect(mockSaveAthleteBestsBatch).not.toHaveBeenCalled();
  });
});

describe("bests shown while a lookup runs", () => {
  it("hands over the downloaded bests of the names it asks about, before the answer", async () => {
    const pending = Promise.withResolvers<unknown>();
    mockFetchApiYearBestsByNames.mockReturnValue(pending.promise);
    mockGetStoredAthleteBestsForNames.mockResolvedValue({
      Fresh: storedBests({ snatch_best: null, cj_best: null, total: null }, true),
    });
    mockGetAllCachedLiftingResultsForAthletes.mockResolvedValue({
      Asked: [liftRow({ date: "2099-01-01", snatch_best: 100, cj_best: 120, total: 220 })],
    });
    const onDownloaded = jest.fn();

    const loading = athleteBests.loadBests(["Fresh", "Asked"], { onDownloaded });
    await flushPromises();
    expect(onDownloaded.mock.calls).toEqual([[{ Asked: bests(100, 120, 220) }]]);
    expect(mockGetAllCachedLiftingResultsForAthletes).toHaveBeenCalledWith(["Asked"]);

    pending.reject(new Error("timed out"));
    await expect(loading).resolves.toEqual({ Fresh: bests(0, 0, 0), Asked: bests(100, 120, 220) });
    expect(mockGetAllCachedLiftingResultsForAthletes).toHaveBeenCalledTimes(1);
  });

  it("never replaces an answer with downloaded bests read after it", async () => {
    const history = Promise.withResolvers<Record<string, AthleteMeetResult[]>>();
    mockGetAllCachedLiftingResultsForAthletes.mockReturnValue(history.promise);
    answerWindow({ bestSnatch: 105, bestCJ: 125, bestTotal: 230 });
    const onDownloaded = jest.fn();

    await expect(athleteBests.loadBests(["Asked"], { onDownloaded })).resolves.toEqual({
      Asked: bests(105, 125, 230),
    });
    history.resolve({ Asked: [liftRow({ date: "2099-01-01", snatch_best: 100, cj_best: 120, total: 220 })] });
    await flushPromises();
    expect(onDownloaded).not.toHaveBeenCalled();
  });
});

describe("a load whose screen closes", () => {
  it("asks for nothing when it closes while the stored bests are read", async () => {
    const stored = Promise.withResolvers<Record<string, never>>();
    mockGetStoredAthleteBestsForNames.mockReturnValue(stored.promise);
    const loading = athleteBests.startLoading(["Athlete A"]);
    await Effect.runPromise(Fiber.interrupt(loading));
    stored.resolve({});
    await flushPromises();
    expect(mockFetchApiYearBestsByNames).not.toHaveBeenCalled();
  });

  it("still keeps the answer of a request already sent", async () => {
    const answer = Promise.withResolvers<unknown>();
    mockFetchApiYearBestsByNames.mockReturnValue(answer.promise);
    const loading = athleteBests.startLoading(["Athlete A"]);
    await flushPromises();
    await Effect.runPromise(Fiber.interrupt(loading));
    answer.resolve({ "Athlete A": { bestSnatch: 90, bestCJ: 110, bestTotal: 200 } });
    await flushPromises();
    expect(mockSaveAthleteBestsBatch).toHaveBeenCalledTimes(1);
    await expect(bestsOf("Athlete A")).resolves.toEqual(bests(90, 110, 200));
    expect(mockFetchApiYearBestsByNames).toHaveBeenCalledTimes(1);
  });
});

describe("a bug while bests load", () => {
  let reported: jest.SpyInstance;
  beforeEach(() => {
    reported = jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => reported.mockRestore());

  it("in the request is reported and answered like a failed request", async () => {
    mockFetchApiYearBestsByNames.mockRejectedValue(mockBug);
    mockGetAllCachedLiftingResultsForAthletes.mockResolvedValue({
      A: [liftRow({ date: "2099-01-01", snatch_best: 100, cj_best: 120, total: 220 })],
    });
    await expect(bestsOf("A")).resolves.toEqual(bests(100, 120, 220));
    expect(reported).toHaveBeenCalledWith("Asking for athlete bests hit a bug", mockBug);
  });

  it("in the downloaded results is reported and keeps the other names' stored bests", async () => {
    mockGetStoredAthleteBestsForNames.mockResolvedValue({
      Stale: storedBests({ snatch_best: 50, cj_best: 60, total: 110 }, false),
    });
    mockFetchApiYearBestsByNames.mockRejectedValue(new Error("offline"));
    mockGetAllCachedLiftingResultsForAthletes.mockRejectedValue(mockBug);
    await expect(athleteBests.loadBests(["Stale", "A"])).resolves.toEqual({ Stale: bests(50, 60, 110) });
    expect(reported).toHaveBeenCalledWith("Reading downloaded athlete bests hit a bug", mockBug);
  });

  it("in the stored bests is reported and fails the load", async () => {
    mockGetStoredAthleteBestsForNames.mockRejectedValue(mockBug);
    await expect(bestsOf("A")).rejects.toBe(mockBug);
    expect(reported).toHaveBeenCalledWith("Loading athlete bests hit a bug", mockBug);
  });

  it("in storing the answer is logged and does not lose it", async () => {
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    answerWindow({ bestSnatch: 90, bestCJ: 110, bestTotal: 200 });
    mockSaveAthleteBestsBatch.mockRejectedValue(mockBug);
    await expect(bestsOf("A")).resolves.toEqual(bests(90, 110, 200));
    expect(warned).toHaveBeenCalledWith("Could not store athlete bests:", mockBug);
    warned.mockRestore();
  });
});

describe("offline fallback date window", () => {
  it("compares result dates as calendar dates, keeping a result on the cutoff day", async () => {
    const { getHistoryCutoffDate, YEAR_BESTS_YEARS } = jest.requireActual<
      typeof import("@/utils/dateTime")
    >("@/utils/dateTime");
    const cutoff = getHistoryCutoffDate(YEAR_BESTS_YEARS);
    mockFetchApiYearBestsByNames.mockRejectedValue(new Error("offline"));
    mockGetAllCachedLiftingResultsForAthletes.mockResolvedValue({ Athlete: [
      liftRow({ date: cutoff, snatch_best: 100, cj_best: 120, total: 220 }),
      liftRow({ date: "2010-01-01", meet: "Old Meet", snatch_best: 150, cj_best: 180, total: 330 }),
      liftRow({ date: "not a date", snatch_best: 90, cj_best: 110, total: 200 }),
    ] });

    const shown = await bestsOf("Athlete");

    expect(shown).toEqual(bests(100, 120, 220));
  });
});

describe("loadBests for a list", () => {
  it("resolves fresh, stale, and never-competed names with one full-history fetch", async () => {
    mockFetchApiYearBestsByNames.mockResolvedValue({
      Fresh: { bestSnatch: 100, bestCJ: 120, bestTotal: 220 },
      Stale: { bestSnatch: 0, bestCJ: 0, bestTotal: 0 },
      Never: { bestSnatch: 0, bestCJ: 0, bestTotal: 0 },
    });
    mockLatestRows.mockResolvedValue([
      liftRow({
        name: "Stale",
        meet: "Old Meet",
        date: "2018-01-01",
        snatch_best: 300,
        cj_best: 360,
        total: 660,
      }),
      liftRow({
        name: "Stale",
        meet: "Recent Meet",
        date: "2021-01-01",
        snatch_best: 90,
        cj_best: 110,
        total: 200,
      }),
    ]);

    const result = await athleteBests.loadBests([
      "Fresh",
      "Stale",
      "Never",
    ]);

    expect(result.Fresh).toEqual(bests(100, 120, 220));
    expect(result.Stale).toEqual(bests(90, 110, 200));
    expect(result.Never).toEqual(bests(0, 0, 0));

    expect(mockLatestRows).toHaveBeenCalledTimes(1);
    expect(mockLatestRows).toHaveBeenCalledWith(["Stale", "Never"]);

    expect(mockSaveAthleteBestsBatch).toHaveBeenCalledTimes(1);
    const persisted = mockSaveAthleteBestsBatch.mock.calls[0][0];
    expect(persisted).toEqual({
      Fresh: { snatch_best: 100, cj_best: 120, total: 220 },
      Stale: { snatch_best: 90, cj_best: 110, total: 200 },
      Never: { snatch_best: null, cj_best: null, total: null },
    });
  });

  it("does not store \"no results\" when the lookup failed", async () => {
    mockFetchApiYearBestsByNames.mockResolvedValue({
      Never: { bestSnatch: 0, bestCJ: 0, bestTotal: 0 },
    });
    mockLatestRows.mockRejectedValue(new Error("timed out"));

    await expect(athleteBests.loadBests(["Never"])).rejects.toThrow("timed out");
    expect(mockSaveAthleteBestsBatch).not.toHaveBeenCalled();
  });

  it("uses fresh stored rows, \"no results\" included, and looks stale ones up again", async () => {
    mockGetStoredAthleteBestsForNames.mockResolvedValue({
      Fresh: storedBests({ snatch_best: 100, cj_best: 120, total: 220 }, true),
      FreshEmpty: storedBests({ snatch_best: null, cj_best: null, total: null }, true),
      Stale: storedBests({ snatch_best: 50, cj_best: 60, total: 110 }, false),
    });
    mockFetchApiYearBestsByNames.mockResolvedValue({
      Stale: { bestSnatch: 55, bestCJ: 65, bestTotal: 120 },
    });

    const result = await athleteBests.loadBests(["Fresh", "FreshEmpty", "Stale"]);

    expect(mockFetchApiYearBestsByNames).toHaveBeenCalledWith(["Stale"], expect.any(String));
    expect(result).toEqual({
      Fresh: bests(100, 120, 220),
      FreshEmpty: bests(0, 0, 0),
      Stale: bests(55, 65, 120),
    });
  });

  it("falls back to stale stored rows when the lookup fails", async () => {
    mockGetStoredAthleteBestsForNames.mockResolvedValue({
      Stale: storedBests({ snatch_best: 50, cj_best: 60, total: 110 }, false),
    });
    mockFetchApiYearBestsByNames.mockRejectedValue(new Error("offline"));

    const result = await athleteBests.loadBests(["Stale", "Unknown"]);

    expect(result).toEqual({
      Stale: bests(50, 60, 110),
    });
    expect(mockSaveAthleteBestsBatch).not.toHaveBeenCalled();
  });

  it("keeps fresh stored and in-memory scores when newly visible names cannot load", async () => {
    mockGetStoredAthleteBestsForNames
      .mockResolvedValueOnce({
        Jane: storedBests({ snatch_best: 120, cj_best: 160, total: 280 }, true),
      })
      .mockResolvedValue({});
    mockFetchApiYearBestsByNames.mockRejectedValue(new Error("offline"));

    const known = { Jane: bests(120, 160, 280) };
    await expect(athleteBests.loadBests(["Jane", "Amy"])).resolves.toEqual(known);
    await expect(athleteBests.loadBests(["Jane", "Lee"])).resolves.toEqual(known);
    expect(mockSaveAthleteBestsBatch).not.toHaveBeenCalled();
  });

  it("matches latest_only rows to the requested name the way the API folds names", async () => {
    mockFetchApiYearBestsByNames.mockResolvedValue({
      "Jane  Doe": { bestSnatch: 0, bestCJ: 0, bestTotal: 0 },
    });
    mockLatestRows.mockResolvedValue([
      liftRow({ name: "jane doe", meet: "Recent Meet", date: "2022-03-01", snatch_best: 70, cj_best: 90, total: 160 }),
    ]);

    const result = await athleteBests.loadBests(["Jane  Doe"]);

    expect(result["Jane  Doe"]).toEqual(bests(70, 90, 160));
  });

  it("matches latest_only rows in another Unicode form to the roster name (#268)", async () => {
    const nfc = "José Núñez".normalize("NFC");
    const nfd = nfc.normalize("NFD");
    mockFetchApiYearBestsByNames.mockResolvedValue({
      [nfd]: { bestSnatch: 0, bestCJ: 0, bestTotal: 0 },
    });
    mockLatestRows.mockResolvedValue([
      liftRow({ name: nfc, meet: "Recent Meet", date: "2022-03-01", snatch_best: 70, cj_best: 90, total: 160 }),
    ]);

    const result = await athleteBests.loadBests([nfd]);

    expect(result[nfd]).toEqual(bests(70, 90, 160));
  });

  it("does not invent a total from a bomb-out at the fallback meet", async () => {
    mockFetchApiYearBestsByNames.mockResolvedValue({
      Bombed: { bestSnatch: 0, bestCJ: 0, bestTotal: 0 },
    });
    mockLatestRows.mockResolvedValue([
      liftRow({
        name: "Bombed",
        meet: "Last Meet",
        date: "2022-05-01",
        snatch_best: 80,
        cj1: -100,
        cj2: -100,
        cj3: -100,
        cj_best: 0,
        total: 0,
      }),
    ]);

    const result = await athleteBests.loadBests(["Bombed"]);

    expect(result.Bombed).toEqual(bests(80, 0, 0));
    expect(mockSaveAthleteBestsBatch).toHaveBeenCalledWith({
      Bombed: { snatch_best: 80, cj_best: null, total: null },
    }, "lookup");
  });
});

describe("the Start List sort without a connection", () => {
  const lifter = (name: string): LiftResult => ({
    memberId: name,
    name,
    age: 25,
    club: "Club",
    gender: "Male",
    weightClass: "89",
    entryTotal: 200,
    adaptive: false,
  });

  it("orders by the downloaded history the rows show when the request fails", async () => {
    const history: Record<string, AthleteMeetResult[]> = {
      Amy: [liftRow({ snatch_best: null, cj_best: null, total: null, snatch1: 90, snatch2: -94, snatch3: 96, cj1: 110, cj2: 114, cj3: -117 })],
      Bea: [liftRow({ snatch_best: 120, cj_best: 150, total: 270 })],
      Cat: [],
    };
    mockFetchApiYearBestsByNames.mockRejectedValue(new Error("offline"));
    mockGetAllCachedLiftingResultsForAthletes.mockImplementation(async (names: string[]) =>
      Object.fromEntries(names.map((name) => [name, history[name] ?? []])),
    );

    const forSort = await athleteBests.loadBests(["Amy", "Bea", "Cat"]);
    const listed = ["Cat", "Amy", "Bea"].map(lifter);
    const sorted = [...listed].sort(compareStartListAthletes("bestTotal", bestsByOwner(forSort, listed)));

    expect(sorted.map(({ name }) => name)).toEqual(["Bea", "Amy", "Cat"]);
    expect(forSort).toEqual({ Amy: bests(96, 114, 210), Bea: bests(120, 150, 270) });
    expect(await bestsOf("Amy")).toEqual(forSort.Amy);
    expect(mockSaveAthleteBestsBatch).not.toHaveBeenCalled();
  });
});

describe("readStoredBests", () => {
  it("answers every name from storage alone, stale ones included", async () => {
    mockGetStoredAthleteBestsForNames.mockResolvedValue({
      A: storedBests({ snatch_best: 100, cj_best: 120, total: 220 }, false),
    });

    await expect(athleteBests.readStoredBests(["A", "B"])).resolves.toEqual({
      A: bests(100, 120, 220),
      B: bests(0, 0, 0),
    });
    expect(mockFetchApiYearBestsByNames).not.toHaveBeenCalled();
  });
});

describe("preloadYearBests", () => {
  it("fetches the warmed names in one batched request, so expanded rows send none", async () => {
    const names = Array.from({ length: 80 }, (_, i) => `Athlete ${i}`);
    answerWindow({ bestSnatch: 100, bestCJ: 120, bestTotal: 220 });

    athleteBests.preloadYearBests(names);
    await flushPromises();

    expect(mockFetchApiYearBestsByNames).toHaveBeenCalledTimes(1);
    expect(mockFetchApiYearBestsByNames).toHaveBeenCalledWith(names, expect.any(String));
    await expect(bestsOf("Athlete 7")).resolves.toEqual(bests(100, 120, 220));
    expect(mockFetchApiYearBestsByNames).toHaveBeenCalledTimes(1);
    expect(mockLatestRows).not.toHaveBeenCalled();
  });

  it("lets a row expanded mid-warm-up wait for the batch instead of sending its own request", async () => {
    let answer!: (value: unknown) => void;
    mockFetchApiYearBestsByNames.mockReturnValue(new Promise((resolve) => (answer = resolve)));

    athleteBests.preloadYearBests(["A", "B"]);
    await flushPromises();
    const row = bestsOf("B");
    answer({
      A: { bestSnatch: 1, bestCJ: 2, bestTotal: 3 },
      B: { bestSnatch: 90, bestCJ: 110, bestTotal: 200 },
    });

    await expect(row).resolves.toEqual(bests(90, 110, 200));
    expect(mockFetchApiYearBestsByNames).toHaveBeenCalledTimes(1);
  });

  it("joins a row's lookup already running instead of asking for that athlete again", async () => {
    let answerRow!: (value: unknown) => void;
    mockFetchApiYearBestsByNames
      .mockReturnValueOnce(new Promise((resolve) => (answerRow = resolve)))
      .mockImplementation(async (names: string[]) =>
        Object.fromEntries(names.map((name) => [name, { bestSnatch: 1, bestCJ: 2, bestTotal: 3 }])),
      );

    const row = bestsOf("B");
    await flushPromises();
    const batch = athleteBests.loadBests(["A", "B"]);
    await flushPromises();
    expect(mockFetchApiYearBestsByNames).toHaveBeenCalledTimes(2);
    expect(mockFetchApiYearBestsByNames.mock.calls[1][0]).toEqual(["A"]);

    answerRow({ B: { bestSnatch: 90, bestCJ: 110, bestTotal: 200 } });
    await expect(row).resolves.toEqual(bests(90, 110, 200));
    await expect(batch).resolves.toEqual({
      A: bests(1, 2, 3),
      B: bests(90, 110, 200),
    });
  });

  it("asks once for a name that session details and the Start List both want", async () => {
    const pending = Promise.withResolvers<unknown>();
    mockFetchApiYearBestsByNames
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ C: { bestSnatch: 1, bestCJ: 2, bestTotal: 3 } });

    athleteBests.preloadYearBests(["A", "B"]);
    await flushPromises();
    const session = athleteBests.loadBests(["B", "C"]);
    await flushPromises();
    expect(mockFetchApiYearBestsByNames.mock.calls.map(([names]) => names)).toEqual([["A", "B"], ["C"]]);

    pending.resolve({ B: { bestSnatch: 90, bestCJ: 110, bestTotal: 200 } });
    await expect(session).resolves.toEqual({ B: bests(90, 110, 200), C: bests(1, 2, 3) });
  });

  it("answers every name of a batch it joins", async () => {
    const pending = Promise.withResolvers<unknown>();
    mockFetchApiYearBestsByNames.mockReturnValueOnce(pending.promise);

    athleteBests.preloadYearBests(["A", "B"]);
    await flushPromises();
    const session = athleteBests.loadBests(["A", "B"]);
    await flushPromises();
    pending.resolve({
      A: { bestSnatch: 1, bestCJ: 2, bestTotal: 3 },
      B: { bestSnatch: 90, bestCJ: 110, bestTotal: 200 },
    });
    await expect(session).resolves.toEqual({ A: bests(1, 2, 3), B: bests(90, 110, 200) });
    expect(mockFetchApiYearBestsByNames).toHaveBeenCalledTimes(1);
  });

  it("keeps a joined row's answer when the rest of the batch fails", async () => {
    const pending = Promise.withResolvers<Record<string, { bestSnatch: number; bestCJ: number; bestTotal: number }>>();
    mockFetchApiYearBestsByNames
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new Error("offline"));

    const row = bestsOf("Jane");
    await flushPromises();
    const batch = athleteBests.loadBests(["Jane", "Amy"]);
    await flushPromises();
    const jane = bests(120, 160, 280);
    pending.resolve({ Jane: { bestSnatch: 120, bestCJ: 160, bestTotal: 280 } });
    await expect(row).resolves.toEqual(jane);
    await expect(batch).resolves.toEqual({ Jane: jane });
  });

  it("leaves no rejection unhandled when a joined warm-up fails before the batch's own lookup answers", async () => {
    const warmUp = Promise.withResolvers<never>();
    const own = Promise.withResolvers<Record<string, { bestSnatch: number; bestCJ: number; bestTotal: number }>>();
    mockFetchApiYearBestsByNames.mockReturnValueOnce(warmUp.promise).mockReturnValueOnce(own.promise);

    athleteBests.preloadYearBests(["Jane"]);
    await flushPromises();
    const batch = athleteBests.loadBests(["Jane", "Amy"]);
    await flushPromises();
    warmUp.reject(new Error("offline"));
    await flushPromises();
    own.resolve({ Amy: { bestSnatch: 90, bestCJ: 110, bestTotal: 200 } });
    await expect(batch).resolves.toEqual({ Amy: bests(90, 110, 200) });
  });

  it("lets a row look itself up rather than wait for a roster-sized batch", async () => {
    const names = Array.from({ length: 101 }, (_, i) => `Athlete ${i}`);
    let answerBatch!: (value: unknown) => void;
    mockFetchApiYearBestsByNames
      .mockReturnValueOnce(new Promise((resolve) => (answerBatch = resolve)))
      .mockResolvedValueOnce({ "Athlete 3": { bestSnatch: 90, bestCJ: 110, bestTotal: 200 } });

    const batch = athleteBests.loadBests(names);
    await flushPromises();
    await expect(bestsOf("Athlete 3")).resolves.toEqual(bests(90, 110, 200));
    expect(mockFetchApiYearBestsByNames).toHaveBeenCalledTimes(2);
    answerBatch({});
    await batch;
  });

  it("swallows a failed warm-up and leaves the row to look itself up", async () => {
    mockFetchApiYearBestsByNames.mockRejectedValueOnce(new Error("offline"));

    athleteBests.preloadYearBests(["A"]);
    await flushPromises();
    answerWindow({ bestSnatch: 90, bestCJ: 110, bestTotal: 200 });

    await expect(bestsOf("A")).resolves.toEqual(bests(90, 110, 200));
    expect(mockFetchApiYearBestsByNames).toHaveBeenCalledTimes(2);
  });
});

describe("in-memory bests cache bound", () => {
  it("serves a repeated name from memory without re-fetching", async () => {
    mockFetchApiYearBestsByNames.mockResolvedValue({
      A: { bestSnatch: 100, bestCJ: 120, bestTotal: 220 },
    });

    await athleteBests.loadBests(["A"]);
    await athleteBests.loadBests(["A"]);

    expect(mockFetchApiYearBestsByNames).toHaveBeenCalledTimes(1);
  });

  it("looks a memoized \"no results\" up again once a day has passed", async () => {
    const start = Date.UTC(2026, 9, 12, 12);
    const now = jest.spyOn(Date, "now").mockReturnValue(start);
    mockFetchApiYearBestsByNames.mockResolvedValue({
      A: { bestSnatch: 0, bestCJ: 0, bestTotal: 0 },
    });

    try {
      await athleteBests.loadBests(["A"]);
      now.mockReturnValue(start + 23 * 60 * 60 * 1000);
      await athleteBests.loadBests(["A"]);
      expect(mockFetchApiYearBestsByNames).toHaveBeenCalledTimes(1);

      now.mockReturnValue(start + 25 * 60 * 60 * 1000);
      await athleteBests.loadBests(["A"]);
      expect(mockFetchApiYearBestsByNames).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it("expires a memoized answer read from storage with the stored entry's age", async () => {
    const start = Date.UTC(2026, 9, 12, 12);
    const now = jest.spyOn(Date, "now").mockReturnValue(start);
    const sixDaysAgo = start - 6 * 24 * 60 * 60 * 1000;
    mockGetStoredAthleteBestsForNames.mockResolvedValueOnce({
      A: {
        bests: { snatch_best: 100, cj_best: 120, total: 220 },
        fetchedAt: sixDaysAgo,
        isFresh: true,
      },
    });
    answerWindow({ bestSnatch: 105, bestCJ: 125, bestTotal: 230 });

    try {
      await expect(bestsOf("A")).resolves.toEqual(bests(100, 120, 220));
      now.mockReturnValue(start + 36 * 60 * 60 * 1000);
      await expect(bestsOf("A")).resolves.toEqual(bests(105, 125, 230));
      expect(mockFetchApiYearBestsByNames).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  });

  it("keeps the newest names and looks the oldest up again after more names than any meet lists", async () => {
    const names = Array.from({ length: 5000 }, (_, i) => `Athlete ${i}`);
    mockFetchApiYearBestsByNames.mockImplementation(
      async (requested: string[]) =>
        Object.fromEntries(
          requested.map((name) => [
            name,
            { bestSnatch: 100, bestCJ: 120, bestTotal: 220 },
          ]),
        ),
    );

    await athleteBests.loadBests(names);
    mockFetchApiYearBestsByNames.mockClear();

    await athleteBests.loadBests([itemAt(names, -1)]);
    expect(mockFetchApiYearBestsByNames).not.toHaveBeenCalled();

    await athleteBests.loadBests([itemAt(names, 0)]);
    expect(mockFetchApiYearBestsByNames).toHaveBeenCalledWith(
      [names[0]],
      expect.any(String),
    );
  });
});
