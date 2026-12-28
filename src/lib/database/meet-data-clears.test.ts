import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import { removeAllStored } from "@/lib/database/storage-batches";
import { storedMeets } from "@/lib/database/meet-data-clears";
import { promised } from "@/test-support/promising";
import { meetYearBestsForgotten } from "@/lib/database/package-bests-snapshot";
import { PACKAGE_ETAG_STORAGE_KEY } from "@/lib/database/package-etags";
import { offlineStoreReady } from "@/lib/database/offline-store-index";
import { captureClearEpoch, registerInFlightPrefetchSettler, resetOfflineClearsForTests, wasClearedSince } from "@/lib/database/offline-clears";
import { clearStorage, failNextWriteOf, isStored, removeStoredItem, storeItem, storedItem, storedKeys, whileFirstReads } from "@/test-support/stored";
import {
  clearAllAthleteHistory,
  clearAllMeetData,
  clearMeetData,
  getExplicitlyDownloadedMeetIds,
  clearExpiredDownloadedMeets,
  clearImplicitMeetData,
  getMeetData,
  markMeetExplicitlyDownloaded,
  readPackageBestsSnapshot,
  saveMeetAthletes,
  savePackageEtag,
  writePackageBestsSnapshot,
} from "@/test-support/promised";

let mockTrustedNow: () => Date | null = () => new Date();

jest.mock("@/lib/api/server-clock", () => jest.requireActual<typeof import("@/test-support/mocked-clock")>("@/test-support/mocked-clock").mockedServerClock(() => mockTrustedNow()));

jest.mock("@/lib/database/storage-batches", () => {
  const actual = jest.requireActual("@/lib/database/storage-batches");
  return { ...actual, removeAllStored: jest.fn(actual.removeAllStored) };
});

describe("clearing several meets", () => {
  beforeEach(async () => {
    clearStorage();
    await promised(offlineStoreReady);
  });

  async function seedMeet(meet: string) {
    await saveMeetAthletes(meet, [
      {
        memberId: `${meet}-1`,
        name: `Athlete ${meet}`,
        age: 25,
        club: "Club",
        gender: "Women",
        weightClass: "71kg",
        entryTotal: 200,
        adaptive: false,
        session: {
          number: 4,
          platform: "Red",
          date: "2026-06-20",
          startTime: "12:00 PM",
          weighInTime: "10:00 AM",
        },
      },
    ] as never);
  }

  it("lists storage keys once for the whole batch, not once per meet", async () => {
    const meets = ["Meet A", "Meet B", "Meet C", "Meet D"];
    for (const meet of meets) {
      await seedMeet(meet);
    }
    jest.clearAllMocks();

    await clearAllMeetData();

    expect(AsyncStorage.getAllKeys).toHaveBeenCalledTimes(1);
  });

  it("still removes every meet's session-athlete keys", async () => {
    const meets = ["Meet A", "Meet B", "Meet C"];
    for (const meet of meets) {
      await seedMeet(meet);
    }
    expect(
      storedKeys().filter((k) =>
        k.startsWith("meetcal_session_athletes_"),
      ),
    ).toHaveLength(3);

    await clearAllMeetData();

    expect(
      storedKeys().filter((k) =>
        k.startsWith("meetcal_session_athletes_"),
      ),
    ).toEqual([]);
    for (const meet of meets) {
      await expect(getMeetData(meet as never)).resolves.toMatchObject({
        athletes: [],
        schedule: null,
      });
    }
  });

  it("does not list storage keys when nothing has expired", async () => {
    await seedMeet("Meet A");
    await markMeetExplicitlyDownloaded("Meet A" as never, true, {
      endDate: "2099-06-20",
    });
    jest.clearAllMocks();

    await clearExpiredDownloadedMeets();

    expect(AsyncStorage.getAllKeys).not.toHaveBeenCalled();
    expect(isStored("meetcal_athletes_Meet A")).toBe(true);
  });
});

describe("clearImplicitMeetData", () => {
  beforeEach(async () => {
    clearStorage();
    await promised(offlineStoreReady);
  });

  const athlete = (meet: string) => ({
    memberId: `${meet}-1`,
    name: `Athlete ${meet}`,
    age: 25,
    club: "Club",
    gender: "Women",
    weightClass: "71kg",
    entryTotal: 200,
    adaptive: false,
  });

  it("clears only meets the user did not download, and never the one being opened", async () => {
    for (const meet of ["Downloaded", "Browsed", "Opening"]) {
      await saveMeetAthletes(meet, [athlete(meet)] as never);
    }
    await markMeetExplicitlyDownloaded("Downloaded" as never, true, { endDate: "2099-06-20" });

    await clearImplicitMeetData("Opening" as never);

    await expect(getMeetData("Downloaded" as never)).resolves.toMatchObject({
      athletes: [expect.objectContaining({ name: "Athlete Downloaded" })],
    });
    await expect(getMeetData("Opening" as never)).resolves.toMatchObject({
      athletes: [expect.objectContaining({ name: "Athlete Opening" })],
    });
    await expect(getMeetData("Browsed" as never)).resolves.toMatchObject({ athletes: [] });
  });

  it("clears nothing when it cannot read which meets were downloaded", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await saveMeetAthletes("Downloaded", [athlete("Downloaded")] as never);
    await markMeetExplicitlyDownloaded("Downloaded" as never, true, { endDate: "2099-06-20" });
    const getItem = jest.mocked(AsyncStorage.getItem);
    const read = getItem.getMockImplementation()!;
    getItem.mockImplementation(async (key) => {
      if (key === "meetcal_explicit_meet_downloads") throw new Error("disk");
      return read(key);
    });

    await clearImplicitMeetData("Opening" as never);
    getItem.mockImplementation(read);

    await expect(getMeetData("Downloaded" as never)).resolves.toMatchObject({
      athletes: [expect.objectContaining({ name: "Athlete Downloaded" })],
    });
    error.mockRestore();
  });

  it.each(["{damaged", "null", "[]"])("clears nothing when the list of downloads is damaged (%s)", async (damaged) => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await saveMeetAthletes("Downloaded", [athlete("Downloaded")] as never);
    storeItem("meetcal_explicit_meet_downloads", damaged);

    await clearImplicitMeetData("Opening" as never);

    expect(isStored("meetcal_athletes_Downloaded")).toBe(true);
    error.mockRestore();
  });

  it.each([
    ["another meet is cleared", () => clearMeetData("Other" as never)],
    ["a meet is downloaded", () => markMeetExplicitlyDownloaded("New", true)],
  ])("keeps the downloaded meets of a damaged list after %s", async (_, change) => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await saveMeetAthletes("Downloaded", [athlete("Downloaded")] as never);
    await savePackageEtag("Downloaded", '"v1"');
    storeItem("meetcal_explicit_meet_downloads", "{damaged");

    await change();
    await clearImplicitMeetData();

    expect(isStored("meetcal_athletes_Downloaded")).toBe(true);
    error.mockRestore();
  });

  it("skips meets the caller says are still downloading", async () => {
    for (const meet of ["Downloading", "Browsed", "Opening"]) {
      await saveMeetAthletes(meet, [athlete(meet)] as never);
    }

    await clearImplicitMeetData("Opening" as never, {
      skip: (meet) => meet === "Downloading",
    });

    await expect(getMeetData("Downloading" as never)).resolves.toMatchObject({
      athletes: [expect.objectContaining({ name: "Athlete Downloading" })],
    });
    await expect(getMeetData("Browsed" as never)).resolves.toMatchObject({ athletes: [] });
  });
});

describe("clearMeetData and the package ETag", () => {
  beforeEach(async () => {
    clearStorage();
    resetOfflineClearsForTests();
    registerInFlightPrefetchSettler(null);
    await promised(offlineStoreReady);
  });

  afterEach(() => {
    registerInFlightPrefetchSettler(null);
  });

  it("drops the meet's ETag and keeps the other meets'", async () => {
    storeItem(
      PACKAGE_ETAG_STORAGE_KEY,
      JSON.stringify({ "Meet A": '"a"', "Meet B": '"b"' }),
    );

    await clearMeetData("Meet A" as never);

    expect(JSON.parse(storedItem(PACKAGE_ETAG_STORAGE_KEY) ?? "{}")).toEqual({
      "Meet B": '"b"',
    });
  });

  it("drops the meet's year bests and keeps the other meets'", async () => {
    const bests = { "Jane Doe": { snatch_best: 90, cj_best: 110, total: 200 } };
    for (const meet of ["Meet A", "Meet B"]) {
      await savePackageEtag(meet, '"a"');
      await writePackageBestsSnapshot(meet, bests);
    }
    await clearMeetData("Meet A");
    await expect(readPackageBestsSnapshot("Meet A")).resolves.toBeNull();
    await expect(readPackageBestsSnapshot("Meet B")).resolves.not.toBeNull();
  });

  it("still removes the meet when its year bests cannot be rewritten", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    await saveMeetAthletes("Meet A", []);
    await writePackageBestsSnapshot("Meet A", { "Jane Doe": { snatch_best: 90, cj_best: 110, total: 200 } });
    failNextWriteOf("@meet_package_year_bests_v1");
    await clearMeetData("Meet A");
    expect(isStored("meetcal_athletes_Meet A")).toBe(false);
    expect(warn).toHaveBeenCalledWith("Could not forget a meet's year bests:", expect.any(Error));
    warn.mockRestore();
  });

  it("keeps the year bests saved for another meet while one meet's are dropped", async () => {
    const bests = { "Jane Doe": { snatch_best: 90, cj_best: 110, total: 200 } };
    await savePackageEtag("Meet A", '"a"');
    await savePackageEtag("Meet B", '"b"');
    await writePackageBestsSnapshot("Meet A", bests);
    await whileFirstReads(() => promised(meetYearBestsForgotten("Meet A")), () => writePackageBestsSnapshot("Meet B", bests));
    await expect(readPackageBestsSnapshot("Meet A")).resolves.toBeNull();
    await expect(readPackageBestsSnapshot("Meet B")).resolves.not.toBeNull();
  });

  it("marks the meet cleared and waits for its earlier download before deleting", async () => {
    await saveMeetAthletes("Meet A", [{ name: "Jane Doe", memberId: "1" }] as never);
    const before = captureClearEpoch();
    const order: string[] = [];
    let release!: () => void;
    registerInFlightPrefetchSettler((meet) => Effect.promise(async () => {
      order.push(`settle:${meet}`);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }));

    const clearing = clearMeetData("Meet A" as never);
    expect(wasClearedSince("Meet A", before)).toBe(true);
    expect(wasClearedSince("Meet B", before)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isStored("meetcal_athletes_Meet A")).toBe(true);
    release();
    await clearing;

    expect(order).toEqual(["settle:Meet A"]);
    expect(isStored("meetcal_athletes_Meet A")).toBe(false);
  });

  it("supersedes every download when all athlete history is cleared", async () => {
    const before = captureClearEpoch();
    const settled: (string | null)[] = [];
    registerInFlightPrefetchSettler((meet) => Effect.sync(() => {
      settled.push(meet);
    }));

    await clearAllAthleteHistory();

    expect(wasClearedSince("Any Meet", before)).toBe(true);
    expect(settled).toEqual([null]);
  });
});

describe("clearAllMeetData", () => {
  beforeEach(async () => {
    clearStorage();
    await promised(offlineStoreReady);
  });

  it("finds and clears a meet whose only data is a session's roster", async () => {
    const key = `meetcal_session_athletes_${encodeURIComponent("Saved: Meet")}:3:Red`;
    storeItem(key, "[]");

    const { meetIds } = await promised(storedMeets());
    expect(meetIds).toContain("Saved: Meet");

    await clearAllMeetData();
    expect(isStored(key)).toBe(false);
  });

  it("un-marks a downloaded meet even when none of its data is left, and reports no failures", async () => {
    await markMeetExplicitlyDownloaded("Marked Only" as never, true, { endDate: "2099-06-20" });

    await expect(clearAllMeetData()).resolves.toEqual({ failed: 0 });

    expect(await getExplicitlyDownloadedMeetIds()).toEqual(new Set());
  });

  it("clears every stored meet, and the marks, when the list of downloads cannot be read", async () => {
    const key = `meetcal_session_athletes_${encodeURIComponent("Meet A")}:3:Red`;
    storeItem(key, "[]");
    await markMeetExplicitlyDownloaded("Meet A" as never, true, { endDate: "2099-06-20" });
    jest.spyOn(console, "error").mockImplementation(() => {});
    const getItem = jest.mocked(AsyncStorage.getItem);
    const read = getItem.getMockImplementation();
    getItem.mockImplementation(async (name: string) => {
      if (name === "meetcal_explicit_meet_downloads") throw new Error("I/O error");
      return read?.(name) ?? null;
    });

    await expect(clearAllMeetData()).resolves.toEqual({ failed: 0 });
    getItem.mockImplementation(read);
    expect(isStored(key)).toBe(false);
    expect(isStored("meetcal_explicit_meet_downloads")).toBe(false);
  });
});

describe("clearMeetData failure order", () => {
  const athlete = (meet: string) => ({
    memberId: `${meet}-1`,
    name: `Athlete ${meet}`,
    age: 25,
    club: "Club",
    gender: "Women",
    weightClass: "71kg",
    entryTotal: 200,
    adaptive: false,
    session: {
      number: 1,
      platform: "Red",
      date: "2099-06-20",
      startTime: "9:00 AM",
      weighInTime: "7:00 AM",
    },
  });

  beforeEach(async () => {
    clearStorage();
    await promised(offlineStoreReady);
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("un-marks the download before removing anything, and rejects when a remove fails", async () => {
    await saveMeetAthletes("Meet A", [athlete("Meet A")] as never);
    await markMeetExplicitlyDownloaded("Meet A" as never, true, { endDate: "2099-06-20" });
    const removeItem = AsyncStorage.removeItem as jest.Mock;
    const realRemove = removeItem.getMockImplementation();
    removeItem.mockImplementation(async (key: string) => {
      if (key === "meetcal_athletes_Meet A") throw new Error("I/O error");
      removeStoredItem(key);
    });

    try {
      await expect(clearMeetData("Meet A" as never)).rejects.toThrow("I/O error");
    } finally {
      removeItem.mockImplementation(realRemove);
    }

    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(new Set());
  });

  it("rejects when the session caches cannot be removed", async () => {
    await saveMeetAthletes("Meet A", [athlete("Meet A")] as never);
    (AsyncStorage.removeMany as jest.Mock).mockRejectedValueOnce(new Error("SQLITE_BUSY"));

    await expect(clearMeetData("Meet A" as never)).rejects.toThrow("SQLITE_BUSY");
    expect(console.error).toHaveBeenCalledWith("Error clearing meet data:", expect.objectContaining({ message: "SQLITE_BUSY" }));
  });

  describe("when one meet cannot be cleared", () => {
    const UNNAMEABLE = "Meet \ud800";

    beforeEach(async () => {
      storeItem("meetcal_offline_store", JSON.stringify({ meets: { [UNNAMEABLE]: { lastSyncTime: 1 }, "Meet B": { lastSyncTime: 1 } } }));
      storeItem("meetcal_athletes_Meet B", "[]");
    });

    it("clears the rest and counts the failure when everything is cleared", async () => {
      await expect(clearAllMeetData()).resolves.toEqual({ failed: 1 });
      expect(isStored("meetcal_athletes_Meet B")).toBe(false);
      expect(console.error).toHaveBeenCalledWith("Error clearing meet data during clear-all:", expect.any(URIError));
    });

    it("clears the rest of the meets that were not downloaded", async () => {
      await expect(clearImplicitMeetData()).resolves.toBeUndefined();
      expect(isStored("meetcal_athletes_Meet B")).toBe(false);
      expect(console.error).toHaveBeenCalledWith("Error clearing implicit meet:", expect.any(URIError));
    });
  });

  it("clears the rest when clearing one meet hits a bug", async () => {
    const bug = new TypeError("not a function");
    const seedTwo = () => {
      storeItem("meetcal_athletes_Meet A", "[]");
      storeItem("meetcal_athletes_Meet B", "[]");
      jest.mocked(removeAllStored).mockReturnValueOnce(Effect.die(bug));
    };

    seedTwo();
    await expect(clearAllMeetData()).resolves.toEqual({ failed: 1 });
    expect(isStored("meetcal_athletes_Meet A") || isStored("meetcal_athletes_Meet B")).toBe(false);
    expect(console.error).toHaveBeenCalledWith("Error clearing meet data during clear-all:", bug);

    seedTwo();
    await expect(clearImplicitMeetData()).resolves.toBeUndefined();
    expect(isStored("meetcal_athletes_Meet A") || isStored("meetcal_athletes_Meet B")).toBe(false);
    expect(console.error).toHaveBeenCalledWith("Error clearing implicit meet:", bug);
  });

  it("reports a failure when it cannot tell what is stored", async () => {
    const disk = new Error("disk");
    jest.mocked(AsyncStorage.getAllKeys).mockRejectedValueOnce(disk);

    await expect(clearAllMeetData()).resolves.toEqual({ failed: 1 });
    expect(console.error).toHaveBeenCalledWith("Error clearing all meet data:", disk);
  });

  it("lands both of two concurrent download marks", async () => {
    await Promise.all([
      markMeetExplicitlyDownloaded("Meet A" as never, true, { endDate: "2099-06-20" }),
      markMeetExplicitlyDownloaded("Meet B" as never, true, { endDate: "2099-07-01" }),
    ]);

    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(new Set(["Meet A", "Meet B"]));
  });

  it("keeps marking after an earlier mark's write failed", async () => {
    (AsyncStorage.setItem as jest.Mock).mockImplementationOnce(async () => {
      throw new Error("SQLITE_FULL");
    });
    await expect(
      markMeetExplicitlyDownloaded("Meet A" as never, true, { endDate: "2099-06-20" }),
    ).rejects.toThrow("SQLITE_FULL");

    await markMeetExplicitlyDownloaded("Meet B" as never, true, { endDate: "2099-07-01" });

    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(new Set(["Meet B"]));
  });
});
