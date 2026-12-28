import { promised } from "@/test-support/promising";
import { removeStored } from "@/lib/device-storage";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { readUnknown } from "@/lib/database/cached-shapes";
import { boundedCacheEntry, BROWSE_CACHE_KEYS, OFFLINE_CACHE_KEYS } from "@/lib/database/offline-cache";
import { clearStorage, holdNextRead, isStored, storeItem, storedKeys } from "@/test-support/stored";
import { clearBrowseCaches, getOfflineCacheSyncedAt, getOfflineCache, readBoundedCacheEntry, readBoundedCacheKeys, removeBoundedCacheEntry, setOfflineCache, writeBoundedCacheEntry } from "@/test-support/promised";

describe("offline cache", () => {
  beforeEach(() => {
    clearStorage();
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("treats a copy its reader cannot use as missing", async () => {
    storeItem("k", JSON.stringify({ data: { rows: "damaged" }, lastSynced: 1 }));
    await expect(getOfflineCache("k", () => undefined)).resolves.toBeNull();
  });

  it("returns null when lastSynced is missing", async () => {
    storeItem("k", JSON.stringify({ data: { rows: [] } }));
    await expect(getOfflineCache("k", readUnknown)).resolves.toBeNull();
  });

  it("does not report a download it could not read as missing", async () => {
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("disk"));
    await expect(getOfflineCacheSyncedAt("k")).rejects.toThrow("disk");
    storeItem("k", "{damaged");
    await expect(getOfflineCacheSyncedAt("k")).resolves.toBeNull();
  });

  it("gives a refused write's caller the error storage threw", async () => {
    const full = new Error("SQLITE_FULL");
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(full);
    await expect(setOfflineCache("k", [1]).catch((error: unknown) => error)).resolves.toBe(full);
  });

  it("does not report a download as removed when storage refuses", async () => {
    const broken = new Error("disk");
    jest.mocked(AsyncStorage.removeItem).mockRejectedValueOnce(broken);
    await expect(promised(removeStored("k")).catch((error: unknown) => error)).resolves.toBe(broken);
  });

  it("logs the error storage threw when a read or a clear fails, and goes on", async () => {
    const broken = new Error("disk");
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(broken);
    await expect(getOfflineCache("k", readUnknown)).resolves.toBeNull();
    expect(console.error).toHaveBeenLastCalledWith("Error reading offline cache:", broken);
    expect(jest.mocked(console.error).mock.lastCall?.[1]).toBe(broken);
    jest.mocked(AsyncStorage.removeItem).mockRejectedValueOnce(broken);
    await expect(clearBrowseCaches()).resolves.toEqual({ failed: 1 });
    expect(console.error).toHaveBeenLastCalledWith("Error clearing offline cache:", broken);
    expect(jest.mocked(console.error).mock.lastCall?.[1]).toBe(broken);
  });
});

describe("bounded browse caches", () => {
  const KEY = "@offline_cache/bounded";

  beforeEach(() => {
    clearStorage();
    jest.spyOn(Date, "now").mockReturnValue(1000);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("removes one entry, and the cache once it holds none", async () => {
    await writeBoundedCacheEntry(KEY, "a", "A", 5);
    await writeBoundedCacheEntry(KEY, "b", "B", 5);
    await removeBoundedCacheEntry(KEY, "a");
    await removeBoundedCacheEntry(KEY, "missing");
    await expect(readBoundedCacheEntry(KEY, "a", readUnknown)).resolves.toBeNull();
    await expect(readBoundedCacheEntry(KEY, "b", readUnknown)).resolves.toMatchObject({ data: "B" });
    await removeBoundedCacheEntry(KEY, "b");
    expect(isStored(KEY)).toBe(false);
  });

  describe("when the cache cannot be read before a write", () => {
    const at = (now: number) => jest.spyOn(Date, "now").mockReturnValue(now);
    const failReads = (times: number) => {
      for (let n = 0; n < times; n += 1) jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("disk"));
    };
    const MINUTES = 60 * 1000;

    beforeEach(async () => {
      jest.spyOn(console, "error").mockImplementation(() => {});
      await writeBoundedCacheEntry(KEY, "a", "A", 5);
    });

    it("keeps what is stored through several writes in one short outage", async () => {
      failReads(2);
      await expect(writeBoundedCacheEntry(KEY, "b", "B", 5)).resolves.toMatchObject({ data: "B" });
      await writeBoundedCacheEntry(KEY, "c", "C", 5);
      await writeBoundedCacheEntry(KEY, "d", "D", 5);
      await expect(readBoundedCacheKeys(KEY)).resolves.toEqual(["a", "d"]);
    });

    it("keeps what is stored when it was read in between two failures", async () => {
      failReads(1);
      await writeBoundedCacheEntry(KEY, "b", "B", 5);
      await readBoundedCacheKeys(KEY);
      at(1000 + 60 * MINUTES);
      failReads(1);
      await writeBoundedCacheEntry(KEY, "c", "C", 5);
      await expect(readBoundedCacheKeys(KEY)).resolves.toEqual(["a"]);
    });

    it("keeps what is stored when the read in between was stopped halfway", async () => {
      failReads(1);
      await writeBoundedCacheEntry(KEY, "b", "B", 5);
      const reading = Effect.runFork(boundedCacheEntry(KEY, "a", readUnknown));
      await Effect.runPromise(Fiber.interrupt(reading));
      at(1000 + 60 * MINUTES);
      failReads(1);
      await writeBoundedCacheEntry(KEY, "c", "C", 5);
      await expect(readBoundedCacheKeys(KEY)).resolves.toEqual(["a"]);
    });

    it("replaces a cache that has stayed unreadable, so it works again", async () => {
      failReads(1);
      await writeBoundedCacheEntry(KEY, "b", "B", 5);
      at(1000 + 5 * MINUTES);
      failReads(1);
      await writeBoundedCacheEntry(KEY, "c", "C", 5);
      await expect(readBoundedCacheKeys(KEY)).resolves.toEqual(["c"]);
    });
  });

  it("reads and caps the unbounded object shape these keys held before", async () => {
    storeItem(
      KEY,
      JSON.stringify({ data: { old1: [1], old2: [2], old3: [3] }, lastSynced: 50 }),
    );
    await expect(readBoundedCacheEntry(KEY, "old2", readUnknown)).resolves.toEqual({
      data: [2],
      lastUpdatedAt: 50,
    });
    await writeBoundedCacheEntry(KEY, "new", [4], 2);
    await expect(readBoundedCacheEntry(KEY, "old1", readUnknown)).resolves.toBeNull();
    await expect(readBoundedCacheEntry(KEY, "old3", readUnknown)).resolves.toEqual({
      data: [3],
      lastUpdatedAt: 50,
    });
  });

  it("skips malformed records and rejects a cap below one", async () => {
    storeItem(
      KEY,
      JSON.stringify({ data: [{ key: "x" }, null, { key: "y", data: 1, lastSynced: 5 }], lastSynced: 5 }),
    );
    await expect(readBoundedCacheEntry(KEY, "x", readUnknown)).resolves.toBeNull();
    await expect(readBoundedCacheEntry(KEY, "y", readUnknown)).resolves.toEqual({ data: 1, lastUpdatedAt: 5 });
    await expect(writeBoundedCacheEntry(KEY, "z", 1, 0)).rejects.toThrow("maxEntries");
  });

  it("clearBrowseCaches removes every browse cache and nothing downloaded", async () => {
    for (const key of BROWSE_CACHE_KEYS) storeItem(key, "{}");
    storeItem(OFFLINE_CACHE_KEYS.records, "{}");
    await clearBrowseCaches();
    expect(storedKeys()).toEqual([OFFLINE_CACHE_KEYS.records]);
    expect(BROWSE_CACHE_KEYS).toEqual(
      expect.arrayContaining([
        OFFLINE_CACHE_KEYS.recordsBrowse,
        OFFLINE_CACHE_KEYS.nationalRankings,
        OFFLINE_CACHE_KEYS.clubAthletes,
        OFFLINE_CACHE_KEYS.clubMeets,
        OFFLINE_CACHE_KEYS.clubMeetStats,
        OFFLINE_CACHE_KEYS.wsoRecordsFiltered,
      ]),
    );
  });

  it("overlapping writes to one cache keep both entries", async () => {
    await Promise.all([
      writeBoundedCacheEntry(KEY, "a", "A", 5),
      writeBoundedCacheEntry(KEY, "b", "B", 5),
    ]);

    await expect(readBoundedCacheEntry(KEY, "a", readUnknown)).resolves.toMatchObject({ data: "A" });
    await expect(readBoundedCacheEntry(KEY, "b", readUnknown)).resolves.toMatchObject({ data: "B" });
  });

  it("a removal and a write that overlap lose neither", async () => {
    await writeBoundedCacheEntry(KEY, "a", "A", 5);
    const release = holdNextRead();
    const removal = removeBoundedCacheEntry(KEY, "a");
    const write = writeBoundedCacheEntry(KEY, "b", "B", 5);
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await Promise.all([removal, write]);

    await expect(readBoundedCacheKeys(KEY)).resolves.toEqual(["b"]);
  });

  it("a refused write fails its own caller only, and the next write goes ahead", async () => {
    const full = new Error("SQLITE_FULL");
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(full);
    const refused = writeBoundedCacheEntry(KEY, "a", "A", 5).catch((error: unknown) => error);
    const next = writeBoundedCacheEntry(KEY, "b", "B", 5);

    await expect(refused).resolves.toBe(full);
    await expect(next).resolves.toMatchObject({ data: "B" });
    await expect(readBoundedCacheKeys(KEY)).resolves.toEqual(["b"]);
  });

  it("a write in progress when a clear starts does not write the cleared entries back", async () => {
    const cacheKey = OFFLINE_CACHE_KEYS.nationalRankings;
    await writeBoundedCacheEntry(cacheKey, "old", "browsed before the clear", 5);

    const release = holdNextRead();
    const write = writeBoundedCacheEntry(cacheKey, "new", "in flight", 5);
    const clear = clearBrowseCaches();
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await Promise.all([write, clear]);

    expect(isStored(cacheKey)).toBe(false);
    await expect(readBoundedCacheEntry(cacheKey, "old", readUnknown)).resolves.toBeNull();
  });
});
