import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";

import { setAccessPassSource } from "@/lib/api/premium-queries";
import { NAMES_QUERY_CHUNK_SIZE } from "@/lib/api/results-api";
import { setApiTransportForTests } from "@/lib/api/transport";
import { athleteHistoryDownloaded, HISTORY_DEFERRED_RETRY_DELAY_MS, type HistoryPass } from "@/lib/database/athlete-history-download";
import { HISTORY_REFRESH_TTL_MS, pendingNamesSaved } from "@/lib/database/history-download-state";
import { clearMeetData } from "@/lib/database/meet-data-clears";
import { prefetchMeetData } from "@/lib/database/meet-manager";
import { packageStorageKey, ATHLETE_HISTORY_KEY_PREFIX, liftingResultsStorageKey } from "@/lib/database/offline-storage-keys";
import { PACKAGE_ETAG_STORAGE_KEY } from "@/lib/database/package-etags";
import { PrefetchCancelledError, type StillWanted } from "@/lib/database/prefetch-requests";
import { promised } from "@/lib/effects";
import { SubscriptionUnchecked } from "@/lib/subscription-unchecked";
import { installMeetServer, taggedPackage, type MeetServer } from "@/test-support/meet-server";
import { apiFailure } from "@/test-support/recording-transport";
import { clearStorage, failNextWriteOf, isStored, seedStorage, storedJson, storedKeys } from "@/test-support/stored";
import { subscribeTestUser } from "@/test-support/subscriber";
import { resultRow } from "@/test-support/wire-rows";
import { saveMeetAthletes } from "@/test-support/promised";

const MEET = "Download Meet";
const PENDING_KEY = "@meet_history_pending_v1";
const SYNCED_KEY = "@meet_history_synced_at_v1";
const YEAR_BESTS_KEY = "@meet_package_year_bests_v1";
const CACHE_INFO_KEY = "@meet_cache_info";

const lifted = (name: string, total = 220) => ({ ...resultRow, event_id: `${name} ${total}`, name, total });

const serve = (server: Partial<MeetServer>) => installMeetServer(server, { retryReads: false });

const historyStored = () => storedKeys().some((key) => key.startsWith(ATHLETE_HISTORY_KEY_PREFIX));

const rosterOf = (...names: string[]) => names.map((name) => ({ name, memberId: name, age: 20, club: "Club", gender: "Men", weightClass: "73kg", entryTotal: 100, adaptive: false }));

const getItem = jest.mocked(AsyncStorage.getItem);
const readStored = getItem.getMockImplementation()!;

const failReadsOf = (failing: string) =>
  getItem.mockImplementation(async (key) => {
    if (key === failing) throw new Error("disk");
    return readStored(key);
  });

const readAgain = () => getItem.mockImplementation(readStored);

const seedJson = (entries: Record<string, unknown>) =>
  seedStorage(Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, JSON.stringify(value)])));

let logged: jest.SpyInstance;

beforeEach(() => {
  clearStorage();
  subscribeTestUser();
  logged = jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  readAgain();
  setApiTransportForTests(null);
});

describe("a history pass", () => {
  const pass = (changes: Partial<HistoryPass> = {}): HistoryPass => ({
    names: ["Athlete A"],
    fullRefresh: true,
    since: Date.now(),
    track: true,
    hadPending: false,
    recorded: true,
    ...changes,
  });

  const wantedFor = (checks: number): StillWanted => {
    let left = checks;
    return Effect.suspend(() => {
      left -= 1;
      return left < 0 ? Effect.fail(new PrefetchCancelledError({ message: "cleared" })) : Effect.void;
    });
  };

  const download = (changes: Partial<HistoryPass>, stillWanted: StillWanted = Effect.void) =>
    promised(athleteHistoryDownloaded(MEET, pass(changes), stillWanted));

  it.each([
    ["before it asks", 0, { asked: 0, stored: false }],
    ["before it stores the answer", 1, { asked: 1, stored: false }],
    ["before it counts the histories as synced", 2, { asked: 1, stored: true }],
  ])("stops %s once the meet is cleared", async (_, checks, { asked, stored }) => {
    const { historyBatches } = serve({ history: () => [lifted("Athlete A")] });

    await expect(download({}, wantedFor(checks))).rejects.toBeInstanceOf(PrefetchCancelledError);

    expect(historyBatches()).toHaveLength(asked);
    expect(historyStored()).toBe(stored);
    expect(isStored(SYNCED_KEY)).toBe(false);
  });

  it("logs a refused batch with the error behind it", async () => {
    serve({ history: () => Promise.reject(apiFailure(500)) });

    await expect(download({})).resolves.toBe("failed");

    expect(logged).toHaveBeenCalledWith("Prefetch athlete history batch failed:", {
      meet: MEET,
      batchSize: 1,
      error: expect.objectContaining({ name: "MeetCalApiError", status: 500 }),
    });
  });

  it("logs a batch that could not be stored with the error behind it", async () => {
    serve({ history: () => [lifted("Athlete A")] });
    failNextWriteOf(ATHLETE_HISTORY_KEY_PREFIX, "disk");

    await expect(download({})).resolves.toBe("failed");

    const [, { error }] = logged.mock.calls.find(([message]) => message === "Prefetch athlete history batch failed:")!;
    expect(error).toEqual(new Error("disk"));
    expect(Object.hasOwn(error, "cause")).toBe(false);
  });

  it.each([
    ["lost its connection", () => Promise.reject(new Error("Network request failed"))],
    ["got an answer nobody can read", () => [null] as never],
  ])("waits before it asks again for a batch that %s", async (_, firstAnswer) => {
    jest.useFakeTimers();
    const askedAt: number[] = [];
    serve({
      history: () => {
        askedAt.push(Date.now());
        return askedAt.length === 1 ? firstAnswer() : [];
      },
    });

    const downloaded = download({});
    await jest.advanceTimersByTimeAsync(HISTORY_DEFERRED_RETRY_DELAY_MS);

    await expect(downloaded).resolves.toBe("saved");
    expect(askedAt[1]! - askedAt[0]!).toBe(HISTORY_DEFERRED_RETRY_DELAY_MS);
  });

  it("does not ask again for a batch the server was too busy to answer", async () => {
    const { historyBatches } = serve({ history: () => Promise.reject(new Error("Your request couldn't be completed. Try again later.")) });
    await expect(download({})).resolves.toBe("failed");
    expect(historyBatches()).toHaveLength(1);
  });

  it("says the subscription could not be checked, and keeps what is left, when no pass can be confirmed", async () => {
    serve({});
    setAccessPassSource(() => Promise.reject(new SubscriptionUnchecked()));
    await expect(download({})).resolves.toBe("unchecked");
    expect(storedJson(PENDING_KEY)).toMatchObject({ [MEET]: { names: ["Athlete A"] } });
  });

  it("names the failed write, not the subscription check, when both stopped it", async () => {
    const names = Array.from({ length: NAMES_QUERY_CHUNK_SIZE + 1 }, (_, index) => `Athlete ${index}`);
    let asked = 0;
    serve({ history: () => (++asked === 1 ? [lifted("Athlete 0")] : Promise.reject(apiFailure(403))) });
    let passes = 0;
    setAccessPassSource(() => (++passes === 1 ? Promise.resolve({ pass: "held", rotatesAt: Date.now() + 86_400_000 }) : Promise.reject(new SubscriptionUnchecked())));
    failNextWriteOf(ATHLETE_HISTORY_KEY_PREFIX, "disk");

    await expect(download({ names })).resolves.toBe("failed");
    expect(passes).toBeGreaterThan(1);
  });

  it("names a write that failed after a batch whose subscription could not be checked", async () => {
    const names = Array.from({ length: NAMES_QUERY_CHUNK_SIZE + 1 }, (_, index) => `Athlete ${index}`);
    let checks = 0;
    const answers = [
      () => Promise.reject(new TypeError("Network request failed")),
      () => Promise.reject(new TypeError("Network request failed")),
      () => Promise.reject(apiFailure(403)),
      () => [lifted(`Athlete ${NAMES_QUERY_CHUNK_SIZE}`)],
    ];
    const { historyBatches } = serve({ history: () => answers.shift()?.() ?? [] });
    setAccessPassSource(() => (++checks === 2 ? Promise.reject(new SubscriptionUnchecked()) : Promise.resolve({ pass: `pass ${checks}`, rotatesAt: Date.now() + 86_400_000 })));
    failNextWriteOf(ATHLETE_HISTORY_KEY_PREFIX, "disk");

    await expect(download({ names })).resolves.toBe("failed");
    expect(historyBatches()).toHaveLength(4);
    expect(checks).toBeGreaterThan(1);
  });

  it("records what is left only for a pass that is tracked", async () => {
    serve({ history: () => Promise.reject(apiFailure(500)) });
    await download({ track: false });
    expect(isStored(PENDING_KEY)).toBe(false);
    await download({});
    expect(storedJson(PENDING_KEY)).toMatchObject({ [MEET]: { names: ["Athlete A"] } });
  });

  it("forgets an earlier unfinished pass once nothing is left to download", async () => {
    seedJson({ [PENDING_KEY]: { [MEET]: { names: ["Gone"], since: Date.now() } } });
    await expect(download({ names: [], track: false, hadPending: true })).resolves.toBe("saved");
    expect(storedJson(PENDING_KEY)).toEqual({});
  });
});

describe("a package that cannot be used", () => {
  it.each([
    ["a result row is damaged", taggedPackage(["Athlete A"], undefined, { meet_results: [null] })],
    ["no result belongs to its athletes", taggedPackage(["Athlete A"], undefined, { meet_results: [lifted("Stranger")] })],
  ])("fails the download, not the app, when %s", async (_, answer) => {
    serve({ packageForMeet: () => answer });
    await expect(prefetchMeetData(MEET)).rejects.toThrow(`Offline prefetch incomplete (${MEET}): meet_package`);
    expect(isStored(liftingResultsStorageKey(MEET))).toBe(false);
  });

  it("fails the download with the reason when the subscription could not be checked", async () => {
    serve({});
    setAccessPassSource(() => Promise.reject(new SubscriptionUnchecked()));
    await expect(prefetchMeetData(MEET)).rejects.toBeInstanceOf(SubscriptionUnchecked);
  });

  it("stops the download of a meet cleared while its package request failed", async () => {
    let cleared: Promise<void> | undefined;
    serve({
      packageForMeet: () => {
        cleared = clearMeetData(MEET);
        throw apiFailure(500);
      },
    });
    await expect(prefetchMeetData(MEET)).rejects.toBeInstanceOf(PrefetchCancelledError);
    await cleared;
  });

  it("stays without a tag when the stored roster is gone and asking again fails", async () => {
    seedJson({ [PACKAGE_ETAG_STORAGE_KEY]: { [MEET]: '"v1"' } });
    const answers = [() => ({ etag: '"v1"' }), () => Promise.reject(apiFailure(500))];
    const { packageTags } = serve({ packageForMeet: () => answers.shift()!() as never });

    await expect(prefetchMeetData(MEET)).rejects.toThrow("meet_package");

    expect(packageTags()).toEqual(['"v1"', undefined]);
    expect(storedJson(PACKAGE_ETAG_STORAGE_KEY)).toEqual({});
  });

  it("asks for the whole package when the stored meet cannot be read", async () => {
    await saveMeetAthletes(MEET, rosterOf("Athlete A"));
    seedJson({ [PACKAGE_ETAG_STORAGE_KEY]: { [MEET]: '"v1"' } });
    failReadsOf("meetcal_offline_store");
    const answers = [{ etag: '"v1"' }, taggedPackage(["Athlete A"], '"v1"')];
    const { packageTags } = serve({
      packageForMeet: () => {
        if (answers.length === 1) readAgain();
        return answers.shift()! as never;
      },
    });

    await prefetchMeetData(MEET);

    expect(packageTags()).toEqual(['"v1"', undefined]);
    expect(historyStored()).toBe(true);
  });
});

describe("a download that runs out of storage", () => {
  const FAILED_AFTER_CLEANUP = "Prefetch meet package failed after cleanup retry:";

  const servedTwice = (second: () => unknown) => {
    seedJson({ [PACKAGE_ETAG_STORAGE_KEY]: { [MEET]: '"old"' } });
    failNextWriteOf(packageStorageKey(MEET));
    const answers = [() => taggedPackage(["Athlete A"], '"first"'), second];
    return serve({ packageForMeet: () => answers.shift()!() as never });
  };

  it.each([
    ["the second package is refused", () => Promise.reject(apiFailure(500)), "MeetCalApiError"],
    ["the second package is damaged", () => taggedPackage([], undefined, { meet_results: [null] }), "Error"],
  ])("says so, and forgets the tag, when %s", async (_, second, errorName) => {
    servedTwice(second);
    await expect(prefetchMeetData(MEET)).rejects.toThrow("meet_package");
    expect(logged).toHaveBeenCalledWith(FAILED_AFTER_CLEANUP, { meet: MEET, error: expect.objectContaining({ name: errorName }) });
    expect(storedJson(PACKAGE_ETAG_STORAGE_KEY)).toEqual({});
  });

  it("does not ask for the package again when the meet is cleared during the cleanup", async () => {
    let cleared: Promise<void> | undefined;
    const { packageTags } = servedTwice(() => taggedPackage(["Athlete A"]));
    jest.mocked(AsyncStorage.getAllKeys).mockImplementationOnce(async () => {
      cleared = clearMeetData(MEET);
      return storedKeys();
    });

    await expect(prefetchMeetData(MEET)).rejects.toBeInstanceOf(PrefetchCancelledError);
    await cleared;

    expect(packageTags()).toHaveLength(1);
    expect(logged).not.toHaveBeenCalledWith(FAILED_AFTER_CLEANUP, expect.anything());
  });
});

describe("which histories a changed package downloads", () => {
  const ROSTER = ["Athlete A", "Athlete B"];
  const stillFresh = () => Date.now() - HISTORY_REFRESH_TTL_MS / 2;

  const downloadedBefore = async () => {
    serve({ packageForMeet: () => taggedPackage(ROSTER, '"v1"', { meet_results: [lifted("Athlete A"), lifted("Athlete B")] }) });
    await prefetchMeetData(MEET);
    seedJson({ [SYNCED_KEY]: { [MEET]: stillFresh() } });
    return serve({ packageForMeet: () => taggedPackage(ROSTER, '"v2"', { meet_results: [lifted("Athlete A", 230), lifted("Athlete B")] }) });
  };

  it("asks only for the athletes whose rows changed", async () => {
    const { historyBatches } = await downloadedBefore();
    await prefetchMeetData(MEET);
    expect(historyBatches()).toEqual([["Athlete A"]]);
  });

  it.each([
    ["the changed names could not be recorded", () => failNextWriteOf(PENDING_KEY, "disk")],
    ["the last package's bests cannot be read", () => failReadsOf(YEAR_BESTS_KEY)],
    ["the last package's tag was dropped", () => seedJson({ [PACKAGE_ETAG_STORAGE_KEY]: {} })],
  ])("asks for the whole roster when %s", async (_, breakIt) => {
    const { historyBatches } = await downloadedBefore();
    breakIt();
    await prefetchMeetData(MEET);
    expect(historyBatches()).toEqual([ROSTER]);
  });

  it("drops the new package's tag when the histories could not be planned", async () => {
    await downloadedBefore();
    const getMany = jest.mocked(AsyncStorage.getMany);
    const readMany = getMany.getMockImplementation()!;
    getMany.mockImplementation(async (keys) => {
      if (keys.some((key) => key.startsWith(ATHLETE_HISTORY_KEY_PREFIX))) throw new Error("disk");
      return readMany(keys);
    });

    await expect(prefetchMeetData(MEET)).rejects.toThrow("athlete_history");
    getMany.mockImplementation(readMany);

    expect(logged).toHaveBeenCalledWith("Prefetch athlete history failed:", { meet: MEET, error: new Error("disk") });
    expect(storedJson(PACKAGE_ETAG_STORAGE_KEY)).toEqual({});
  });
});

it("records no names as waiting when a changed package changes nobody", async () => {
  await promised(pendingNamesSaved(MEET, []));
  expect(isStored(PENDING_KEY)).toBe(false);
});

it("reports a history pass that could not be planned, and keeps the tag of an unchanged package", async () => {
  serve({ packageForMeet: () => taggedPackage(["Athlete A"], '"v1"') });
  await prefetchMeetData(MEET);
  serve({ packageForMeet: () => ({ etag: '"v1"' }) as never });
  const disk = new Error("disk");
  jest.mocked(AsyncStorage.getMany).mockRejectedValueOnce(disk);

  await expect(prefetchMeetData(MEET)).rejects.toThrow("athlete_history");

  expect(logged).toHaveBeenCalledWith("Prefetch athlete history failed:", { meet: MEET, error: disk });
  expect(storedJson(PACKAGE_ETAG_STORAGE_KEY)).toEqual({ [MEET]: '"v1"' });
});

it("cleans up and tries again when the phone is full while it forgets an old package's tag", async () => {
  seedJson({ [PACKAGE_ETAG_STORAGE_KEY]: { [MEET]: '"v1"' } });
  const answers = [() => ({ etag: '"v1"' }), () => taggedPackage(["Athlete A"], '"v2"')];
  const { packageTags } = serve({ packageForMeet: () => answers.shift()!() as never, history: () => [lifted("Athlete A")] });
  let tagReads = 0;
  getItem.mockImplementation(async (key) => {
    if (key === PACKAGE_ETAG_STORAGE_KEY && ++tagReads === 2) throw new Error("disk");
    return readStored(key);
  });
  jest.mocked(AsyncStorage.removeItem).mockRejectedValueOnce(new Error("database or disk is full (code 13 SQLITE_FULL)"));

  await prefetchMeetData(MEET);

  expect(packageTags()).toHaveLength(2);
  expect(storedJson(PACKAGE_ETAG_STORAGE_KEY)).toEqual({ [MEET]: '"v2"' });
});

it("counts the meet as opened when it finishes, and removes the oldest meet not downloaded", async () => {
  jest.useFakeTimers();
  seedJson({ [CACHE_INFO_KEY]: { totalSize: 0, meets: Object.fromEntries(["A", "B", "C", "D"].map((name, i) => [name, { lastAccessed: i + 1, size: 0 }])) } });
  serve({
    packageForMeet: () => taggedPackage(["Athlete A"]),
    history: () => new Promise((answer) => setTimeout(() => answer([]), 5000)),
  });

  const download = prefetchMeetData(MEET);
  await jest.advanceTimersByTimeAsync(5000);
  await download;

  const { meets } = storedJson(CACHE_INFO_KEY) as { meets: Record<string, { lastAccessed: number }> };
  expect(meets[MEET]?.lastAccessed).toBe(Date.now());
  expect(Object.keys(meets).sort()).toEqual(["B", "C", "D", MEET]);
});
