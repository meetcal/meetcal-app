import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";

import { readApiLiftingResult } from "@/lib/api/api-athlete-mappers";
import { READ_MAX_ATTEMPTS, READ_RETRY_MAX_DELAY_MS } from "@/lib/api/network-policy";
import { setApiTransportForTests } from "@/test-support/promised-transport";
import { orphanedHistoryPruned } from "@/lib/database/athlete-history-clears";
import { HISTORY_DEFERRED_RETRY_DELAY_MS } from "@/lib/database/athlete-history-download";
import { implicitMeetDataCleared } from "@/lib/database/meet-data-clears";
import { prefetchMeetData } from "@/test-support/promised-prefetch";
import { ATHLETE_HISTORY_KEY_PREFIX, packageStorageKey } from "@/lib/database/offline-storage-keys";
import { offlineStoreReady } from "@/lib/database/offline-store-index";
import { promised } from "@/test-support/promising";
import { PACKAGE_ETAG_STORAGE_KEY } from "@/lib/database/package-etags";
import { itemAt } from "@/test-support/checked-access";
import { installMeetServer, taggedPackage } from "@/test-support/meet-server";
import { apiFailure } from "@/test-support/recording-transport";
import { clearStorage, failNextWriteOf, storedJson } from "@/test-support/stored";
import { subscribeTestUser } from "@/test-support/subscriber";
import { resultRow } from "@/test-support/wire-rows";
import { clearAllAthleteHistory, findAthleteNamesWithoutHistory, getAllCachedLiftingResultsForAthlete, getMeetData, markHistorySynced, planAthleteHistory, writePendingHistory } from "@/test-support/promised";

jest.mock("@/lib/database/meet-data-clears", () => {
  const actual = jest.requireActual("@/lib/database/meet-data-clears");
  return { ...actual, implicitMeetDataCleared: jest.fn(actual.implicitMeetDataCleared) };
});

jest.mock("@/lib/database/athlete-history-clears", () => {
  const actual = jest.requireActual("@/lib/database/athlete-history-clears");
  return { ...actual, orphanedHistoryPruned: jest.fn(actual.orphanedHistoryPruned) };
});

const lifted = (name: string, date: string) => ({ ...resultRow, event_id: `${name} ${date}`, name, date });

const storedHistory = (name: string) => getAllCachedLiftingResultsForAthlete(name);

const HISTORY_PENDING_KEY = "@meet_history_pending_v1";

const ALL_RETRIES_MS = READ_MAX_ATTEMPTS * READ_RETRY_MAX_DELAY_MS;

describe("full athlete history download", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => {});
    clearStorage();
    await clearAllAthleteHistory();
    await promised(offlineStoreReady);
    subscribeTestUser();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    setApiTransportForTests(null);
  });

  it("downloads the whole roster when the athletes still waiting cannot be read, so none is forgotten", async () => {
    const meet = "History Meet Waiting";
    const roster = ["Athlete A", "Athlete B", "Athlete C"];
    await markHistorySynced(meet);
    await writePendingHistory(meet, { names: ["Athlete A"], since: Date.now(), full: false });
    const getItem = jest.mocked(AsyncStorage.getItem);
    const readStored = getItem.getMockImplementation()!;
    getItem.mockImplementation(async (key) => {
      if (key !== HISTORY_PENDING_KEY) return readStored(key);
      getItem.mockImplementation(readStored);
      throw new Error("disk");
    });

    const pass = await planAthleteHistory(meet, roster, { packageChanged: true, changedNames: ["Athlete B"], force: false });
    getItem.mockImplementation(readStored);

    expect(pass).toMatchObject({ names: roster, fullRefresh: true, hadPending: true, recorded: true });
    expect(storedJson(HISTORY_PENDING_KEY)).toMatchObject({ [meet]: { names: roster } });
  });

  it("caches each athlete's full history from /by-names, not the capped recent window", async () => {
    const recent = lifted("Athlete A", "2025-06-01");
    const old = lifted("Athlete A", "2014-06-01");
    const other = lifted("Athlete B", "2010-06-01");
    const { historyBatches } = installMeetServer({
      packageForMeet: () => taggedPackage(["Athlete A", "Athlete B", "Athlete C"]),
      history: () => [recent, old, other],
    });

    await prefetchMeetData("History Meet A");

    expect(historyBatches()).toEqual([["Athlete A", "Athlete B", "Athlete C"]]);
    await expect(storedHistory("Athlete A")).resolves.toEqual([recent, old].map(readApiLiftingResult));
    await expect(storedHistory("Athlete B")).resolves.toEqual([readApiLiftingResult(other)]);
    await expect(findAthleteNamesWithoutHistory(["Athlete C"])).resolves.toEqual([]);
  });

  it("files result rows in another Unicode form under the roster's name (#268)", async () => {
    const nfc = "José Núñez".normalize("NFC");
    const nfd = nfc.normalize("NFD");
    const rows = [lifted(nfc, "2025-06-01"), lifted(nfc, "2024-06-01")];
    installMeetServer({ packageForMeet: () => taggedPackage([nfd]), history: () => rows });

    await prefetchMeetData("History Meet NFC");

    await expect(storedHistory(nfd)).resolves.toEqual(rows.map(readApiLiftingResult));
  });

  it("fetches history in sequential batches to keep peak memory bounded", async () => {
    const names = Array.from({ length: 50 }, (_, i) => `Athlete ${i + 1}`);
    const missingAtRequest: number[] = [];
    const { historyBatches } = installMeetServer({
      packageForMeet: () => taggedPackage(names),
      history: async () => {
        missingAtRequest.push((await findAthleteNamesWithoutHistory(names)).length);
        return [];
      },
    });

    await prefetchMeetData("History Meet B");

    expect(historyBatches().map((batch) => batch.length)).toEqual([40, 10]);
    expect(missingAtRequest).toEqual([50, 10]);
    await expect(findAthleteNamesWithoutHistory(names)).resolves.toEqual([]);
  });

  it("marks history incomplete after a 429, which the read policy has already retried", async () => {
    jest.useFakeTimers();
    const { historyBatches } = installMeetServer({
      packageForMeet: () => taggedPackage(["Athlete A"]),
      history: () => {
        throw apiFailure(429);
      },
    });

    const failure = expect(prefetchMeetData("History Meet Limited")).rejects.toThrow(/athlete_history/);
    await jest.advanceTimersByTimeAsync(ALL_RETRIES_MS + HISTORY_DEFERRED_RETRY_DELAY_MS);
    await failure;

    expect(historyBatches()).toHaveLength(READ_MAX_ATTEMPTS);
    await expect(findAthleteNamesWithoutHistory(["Athlete A"])).resolves.toEqual(["Athlete A"]);
  });

  describe("when the phone runs out of storage while the package is stored", () => {
    function serveTwoPackages(failingKey: string, history: () => ReturnType<typeof lifted>[]) {
      const packages = [taggedPackage(["Athlete A"], '"first"'), taggedPackage(["Athlete A"], '"retry"')];
      installMeetServer({ packageForMeet: () => itemAt(packages.splice(0, 1), 0), history });
      failNextWriteOf(failingKey);
    }

    it.each([
      ["schedule and roster", packageStorageKey("Recovery Meet A")],
      ["package index", "meetcal_offline_store"],
    ])("re-runs the whole ingest, history included, after a SQLITE_FULL cleanup for the %s", async (_name, failingKey) => {
      const row = lifted("Athlete A", "2025-01-01");
      const steps: string[] = [];
      jest.mocked(implicitMeetDataCleared).mockImplementationOnce(() => Effect.sync(() => void steps.push("clear")));
      jest.mocked(orphanedHistoryPruned).mockImplementationOnce(() => Effect.sync(() => steps.push("prune")));
      serveTwoPackages(failingKey, () => {
        steps.push("history");
        return [row];
      });

      await prefetchMeetData("Recovery Meet A");

      expect(steps).toEqual(["clear", "prune", "history"]);
      expect(orphanedHistoryPruned).toHaveBeenCalledWith({ keepNames: ["Athlete A"] });
      const saved = await getMeetData("Recovery Meet A");
      expect(saved.athletes).toMatchObject([{ name: "Athlete A" }]);
      expect(saved.schedule).toHaveLength(1);
      await expect(storedHistory("Athlete A")).resolves.toEqual([readApiLiftingResult(row)]);
      expect(storedJson(PACKAGE_ETAG_STORAGE_KEY)).toEqual({ "Recovery Meet A": '"retry"' });
    });

    it("keeps the re-ingested package's ETag but reports failure when history fails too", async () => {
      serveTwoPackages(packageStorageKey("Recovery Meet B"), () => {
        failNextWriteOf(ATHLETE_HISTORY_KEY_PREFIX);
        return [lifted("Athlete A", "2025-01-01")];
      });

      await expect(prefetchMeetData("Recovery Meet B")).rejects.toThrow(/athlete_history/);

      expect(storedJson(PACKAGE_ETAG_STORAGE_KEY)).toEqual({ "Recovery Meet B": '"retry"' });
      expect(storedJson(HISTORY_PENDING_KEY)).toEqual({
        "Recovery Meet B": { names: ["Athlete A"], since: expect.any(Number) },
      });
    });
  });

  it("retries a batch that lost its connection once, after the rest of the pass, and completes", async () => {
    jest.useFakeTimers();
    const names = Array.from({ length: 100 }, (_, i) => `Athlete ${i + 1}`);
    const row = lifted("Athlete 41", "2025-01-01");
    let failuresLeft = READ_MAX_ATTEMPTS;
    const { historyBatches } = installMeetServer({
      packageForMeet: () => taggedPackage(names),
      history: (batch) => {
        if (!batch.includes("Athlete 41")) return [];
        if (failuresLeft === 0) return [row];
        failuresLeft -= 1;
        throw new Error("Network request failed");
      },
    });

    const download = expect(prefetchMeetData("History Meet Timeout")).resolves.toBeUndefined();
    await jest.advanceTimersByTimeAsync(ALL_RETRIES_MS + HISTORY_DEFERRED_RETRY_DELAY_MS);
    await download;

    const firstNames = historyBatches().map((batch) => batch[0]);
    expect(firstNames).toEqual([
      "Athlete 1",
      ...Array.from({ length: READ_MAX_ATTEMPTS }, () => "Athlete 41"),
      "Athlete 81",
      "Athlete 41",
    ]);
    await expect(storedHistory("Athlete 41")).resolves.toEqual([readApiLiftingResult(row)]);
  });

  it("reports a failed history write instead of silently succeeding, and does not ask for the batch again", async () => {
    const { historyBatches } = installMeetServer({
      packageForMeet: () => taggedPackage(["Athlete A"]),
      history: () => {
        failNextWriteOf(ATHLETE_HISTORY_KEY_PREFIX);
        return [lifted("Athlete A", "2025-01-01")];
      },
    });

    await expect(prefetchMeetData("History Meet Write")).rejects.toThrow(/athlete_history/);

    expect(historyBatches()).toHaveLength(1);
    expect(AsyncStorage.setMany).toHaveBeenCalled();
  });
});
