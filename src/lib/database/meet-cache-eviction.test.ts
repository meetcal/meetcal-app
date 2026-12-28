import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import { setApiTransportForTests } from "@/test-support/promised-transport";
import { meetDataCleared } from "@/lib/database/meet-data-clears";
import { prefetchCriticalMeetData, prefetchMeetData } from "@/test-support/promised-prefetch";
import { inMeetTurn, offlineStoreReady } from "@/lib/database/offline-store-index";
import { isClearRunning } from "@/lib/database/offline-clears";
import { PACKAGE_ETAG_STORAGE_KEY } from "@/lib/database/package-etags";
import { StorageFailed } from "@/lib/device-storage";
import { caught } from "@/lib/effects";
import { promised } from "@/test-support/promising";
import { deferred, until } from "@/test-support/async";
import { installMeetServer, taggedPackage } from "@/test-support/meet-server";
import { clearStorage, seedStorage, storedJson, whileFirstReads } from "@/test-support/stored";
import { subscribeTestUser } from "@/test-support/subscriber";
import { cleanupOldMeetData, clearCachedMeetsList, clearImplicitMeetData, getExplicitlyDownloadedMeetIds, getStoredPackageEtag, markMeetExplicitlyDownloaded, savePackageEtag, touchMeetAccess } from "@/test-support/promised";

jest.mock("@/lib/database/meet-data-clears", () => {
  const actual = jest.requireActual("@/lib/database/meet-data-clears");
  return { ...actual, meetDataCleared: jest.fn(actual.meetDataCleared) };
});

const mockMeetDataCleared = jest.mocked(meetDataCleared);

const MEET_CACHE_KEY = "@meet_cache_info";

type CacheInfo = { totalSize: number; meets: Record<string, { lastAccessed: number; size: number }> };

const storedCacheInfo = () => storedJson(MEET_CACHE_KEY) as CacheInfo;

function openedLongAgo(meets: Record<string, number>): void {
  seedStorage({
    [MEET_CACHE_KEY]: JSON.stringify({
      totalSize: 0,
      meets: Object.fromEntries(
        Object.entries(meets).map(([meet, lastAccessed]) => [meet, { lastAccessed, size: 0 }]),
      ),
    }),
  });
}

const clearedMeets = () => mockMeetDataCleared.mock.calls.map(([meet]) => meet);

beforeEach(async () => {
  jest.clearAllMocks();
  clearStorage();
  await promised(offlineStoreReady);
  subscribeTestUser();
});

afterEach(() => {
  setApiTransportForTests(null);
});

describe("cache eviction during prefetch", () => {
  it.each([
    ["eviction", () => cleanupOldMeetData()],
    ["storage recovery", () => clearImplicitMeetData()],
  ] as const)("leaves a newly downloaded package alone while %s is waiting its turn", async (_name, sweep) => {
    openedLongAgo({ A: 1, B: 2, C: 3, D: 4 });
    seedStorage({ meetcal_athletes_A: "[]" });
    const release = deferred();
    const writing = Effect.runPromise(inMeetTurn("A", Effect.promise(() => release.promise)));
    const clearing = sweep();
    try {
      await until(() => isClearRunning("A"));
      await savePackageEtag("A", '"new"');
      await markMeetExplicitlyDownloaded("A", true);
    } finally {
      release.resolve();
      await writing;
      await clearing;
    }
    await expect(getExplicitlyDownloadedMeetIds()).resolves.toContain("A");
    await expect(getStoredPackageEtag("A")).resolves.toBe('"new"');
    expect(storedCacheInfo().meets.A).toBeDefined();
  });

  it("drops malformed cache entries before eviction and recomputes size", async () => {
    installMeetServer();
    seedStorage({
      [MEET_CACHE_KEY]: JSON.stringify({
        totalSize: "broken",
        meets: {
          "Valid Meet": { lastAccessed: 1, size: 10 },
          "Null Meet": null,
          "Invalid Size": { lastAccessed: 2, size: "huge" },
          "Invalid Access": { lastAccessed: null, size: 10 },
        },
      }),
    });
    await touchMeetAccess("New Meet");
    expect(storedCacheInfo()).toEqual({
      totalSize: 10,
      meets: {
        "Valid Meet": { lastAccessed: 1, size: 10 },
        "New Meet": { lastAccessed: expect.any(Number), size: 0 },
      },
    });
  });

  it("evicts the least-recently-used implicit meets but keeps explicitly downloaded ones", async () => {
    installMeetServer();
    openedLongAgo({ "Downloaded Meet": 1, "Meet E": 5, "Meet D": 4, "Meet C": 3, "Meet B": 2 });
    await markMeetExplicitlyDownloaded("Downloaded Meet", true);

    await prefetchCriticalMeetData("Meet F");

    expect(clearedMeets().sort()).toEqual(["Meet B", "Meet C"]);
  });

  describe("while the sweep is clearing a meet", () => {
    async function openAnotherWhileClearing(openedMeanwhile: string) {
      installMeetServer();
      openedLongAgo({ "Meet E": 5, "Meet D": 4, "Meet B": 2 });
      const clearing = deferred();
      mockMeetDataCleared.mockReturnValueOnce(Effect.promise(() => clearing.promise).pipe(Effect.as(true)));

      const opening = prefetchCriticalMeetData("Meet F");
      await until(() => mockMeetDataCleared.mock.calls.length > 0);
      expect(clearedMeets()).toContain("Meet B");
      await touchMeetAccess(openedMeanwhile);
      clearing.resolve();
      await opening;
      return storedCacheInfo().meets;
    }

    it("keeps an access stamped for another meet", async () => {
      const meets = await openAnotherWhileClearing("Meet G");
      expect(Object.keys(meets).sort()).toEqual(["Meet D", "Meet E", "Meet F", "Meet G"]);
    });

    it("keeps the access stamp of the meet itself, reopened", async () => {
      const meets = await openAnotherWhileClearing("Meet B");
      expect(meets["Meet B"]).toEqual({ lastAccessed: expect.any(Number), size: 0 });
      expect(meets["Meet B"]?.lastAccessed).toBeGreaterThan(5);
    });
  });

  it("does not evict a meet whose open starts while its ETag is being cleared", async () => {
    const roster = deferred<[]>();
    installMeetServer({ roster: (meet) => (meet === "Meet B" ? roster.promise : []) });
    openedLongAgo({ "Meet E": 5, "Meet D": 4, "Meet B": 2 });
    const etagWrite = deferred();
    let etagParked = false;
    const setItem = jest.mocked(AsyncStorage.setItem);
    const write = setItem.getMockImplementation()!;
    setItem.mockImplementation(async (key, value) => {
      if (key === PACKAGE_ETAG_STORAGE_KEY && !etagParked) {
        etagParked = true;
        await etagWrite.promise;
      }
      return write(key, value);
    });

    try {
      const openingF = prefetchCriticalMeetData("Meet F");
      await until(() => etagParked);
      const openingB = prefetchCriticalMeetData("Meet B");
      etagWrite.resolve();
      await openingF;

      expect(clearedMeets()).not.toContain("Meet B");
      roster.resolve([]);
      await openingB;
      expect(storedCacheInfo().meets["Meet B"]).toBeDefined();
    } finally {
      setItem.mockImplementation(write);
    }
  });

  it("does not evict a meet that is being opened", async () => {
    const roster = deferred<[]>();
    installMeetServer({ roster: (meet) => (meet === "Meet B" ? roster.promise : []) });
    openedLongAgo({ "Meet E": 5, "Meet D": 4, "Meet C": 3, "Meet B": 2 });

    const openingB = prefetchCriticalMeetData("Meet B");
    await prefetchCriticalMeetData("Meet F");

    expect(clearedMeets()).not.toContain("Meet B");
    roster.resolve([]);
    await openingB;
  });
});

describe("eviction during a full prefetch", () => {
  it("never evicts the meet whose download is in flight, and stamps its access up front", async () => {
    const history = deferred<[]>();
    const { historyBatches } = installMeetServer({
      packageForMeet: () => taggedPackage(["Athlete D"]),
      history: () => history.promise,
    });
    openedLongAgo({ D: 1 });

    const startedAt = Date.now();
    const download = prefetchMeetData("D");
    await until(() => historyBatches().length > 0);
    expect(storedCacheInfo().meets.D?.lastAccessed).toBeGreaterThanOrEqual(startedAt);

    for (const other of ["E", "F", "G"]) await prefetchCriticalMeetData(other);
    expect(clearedMeets()).not.toContain("D");

    history.resolve([]);
    await expect(download).resolves.toBeUndefined();
    expect(clearedMeets()).not.toContain("D");
    expect(storedCacheInfo().meets.D).toBeDefined();
  });

  it.each([
    ["cannot be cleared", Effect.fail(new StorageFailed(caught(new Error("disk"))))],
    ["hits a bug", Effect.die(new TypeError("not a function"))],
  ])("evicts the meets it can when one %s, and never rejects", async (_what, clearing) => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    openedLongAgo({ F: 100, E: 99, D: 98, C: 97, B: 96, A: 95 });
    mockMeetDataCleared.mockReturnValueOnce(clearing);
    await expect(cleanupOldMeetData()).resolves.toBeUndefined();
    expect(Object.keys(storedCacheInfo().meets)).toEqual(["F", "E", "D", "C"]);
    warn.mockRestore();
  });

  it("does not evict a meet opened since the sweep read the list", async () => {
    openedLongAgo({ F: 100, E: 99, D: 98, C: 97, B: 96 });
    mockMeetDataCleared.mockImplementationOnce(() => Effect.promise(() => touchMeetAccess("B")).pipe(Effect.as(true)));

    await cleanupOldMeetData();

    expect(clearedMeets()).toEqual(["C"]);
    expect(Object.keys(storedCacheInfo().meets).sort()).toEqual(["B", "D", "E", "F"]);
  });

  it("stops evicting when the list of opened meets turns out damaged during the sweep", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    openedLongAgo({ F: 100, E: 99, D: 98, C: 97, B: 96 });
    mockMeetDataCleared.mockImplementationOnce(() => Effect.sync(() => seedStorage({ "@meet_cache_info": "{damaged" })).pipe(Effect.as(true)));
    jest.spyOn(console, "error").mockImplementationOnce(() => {});

    await cleanupOldMeetData();

    expect(clearedMeets()).toEqual(["C"]);
    warn.mockRestore();
  });

  it("evicts nothing when it cannot tell which meets were downloaded", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const disk = new Error("disk");
    openedLongAgo({ F: 100, E: 99, D: 98, C: 97 });
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(disk);

    await expect(cleanupOldMeetData()).resolves.toBeUndefined();
    expect(clearedMeets()).toEqual([]);
    expect(warn).toHaveBeenCalledWith("Could not read which meets are cached or downloaded; evicting none:", disk);
    warn.mockRestore();
  });

  it("evicts nothing when the list of downloads is damaged", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    openedLongAgo({ F: 100, E: 99, D: 98, C: 97 });
    seedStorage({ meetcal_explicit_meet_downloads: "{damaged" });

    await cleanupOldMeetData();

    expect(clearedMeets()).toEqual([]);
    warn.mockRestore();
  });

  it("lands both of two meets opened at once", async () => {
    await whileFirstReads(() => touchMeetAccess("A"), () => touchMeetAccess("B"));
    expect(Object.keys(storedCacheInfo().meets).sort()).toEqual(["A", "B"]);
  });

  it("stays cleared when a meet was being opened as the list was cleared", async () => {
    openedLongAgo({ A: 1 });
    await whileFirstReads(() => touchMeetAccess("B"), () => clearCachedMeetsList());
    await expect(AsyncStorage.getItem(MEET_CACHE_KEY)).resolves.toBeNull();
  });

  it("does not reject when the cached list cannot be removed", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const disk = new Error("disk");
    jest.mocked(AsyncStorage.removeMany).mockRejectedValueOnce(disk);

    await expect(clearCachedMeetsList()).resolves.toEqual({ failed: 1 });
    expect(error).toHaveBeenCalledWith("Error clearing cached meets list:", disk);
    error.mockRestore();
  });

  it("does not forget the other meets when the list of them cannot be read", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    openedLongAgo({ A: 1 });
    const stored = storedCacheInfo();
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("disk"));
    await touchMeetAccess("B");
    expect(storedCacheInfo()).toEqual(stored);
    error.mockRestore();
  });
});
