import AsyncStorage from "@react-native-async-storage/async-storage";
import { clearAllMeetData, clearMeetData, storedMeets } from "@/lib/database/meet-data-clears";
import { getMeetData, getMeetSchedule } from "@/lib/database/meet-data-reads";
import { getMeetWriteGeneration, initStore } from "@/lib/database/offline-store-index";
import { saveMeetAthletes } from "@/lib/database/meet-data-saves";
import { storeSchedule } from "@/test-support/stored-schedule";
import { promised } from "@/lib/effects";
import { clearStorage, isStored, removeStoredItem, storeItem, storedItem, storedKeys, whileFirstReads } from "@/test-support/stored";
import { updateMeetEntry } from "@/test-support/promised";

let mockTrustedNow: () => Date | null = () => new Date();

jest.mock("@/lib/api/server-clock", () => ({
  getTrustedNow: () => mockTrustedNow(),
}));

describe("meet write generation", () => {
  beforeEach(async () => {
    clearStorage();
    await initStore();
  });

  const schedule = [
    {
      date: "2026-06-20",
      fullDate: "2026-06-20",
      sessions: [{ id: "s1", number: 1, startTime: "10:00 AM", weighInTime: "8:00 AM", platforms: [] }],
    },
  ] as any;

  it("changes when a write to the meet is queued and again when it lands", async () => {
    const before = getMeetWriteGeneration("Gen Meet");
    const saving = saveMeetAthletes("Gen Meet", [{ name: "A", meet: "Gen Meet" }] as any);
    const queued = getMeetWriteGeneration("Gen Meet");
    expect(queued).not.toBe(before);

    await saving;
    await Promise.resolve();
    expect(getMeetWriteGeneration("Gen Meet")).not.toBe(queued);
  });

  it("changes for clears and roster writes, and only for that meet", async () => {
    const other = getMeetWriteGeneration("Other Meet");
    let last = getMeetWriteGeneration("Gen Meet");
    for (const write of [
      () => saveMeetAthletes("Gen Meet", [{ name: "A", meet: "Gen Meet" }] as any),
      () => clearMeetData("Gen Meet" as any),
    ]) {
      await write();
      await Promise.resolve();
      const next = getMeetWriteGeneration("Gen Meet");
      expect(next).not.toBe(last);
      last = next;
    }
    expect(getMeetWriteGeneration("Other Meet")).toBe(other);
  });

  it("is left alone by reads", async () => {
    await storeSchedule("Gen Meet", schedule);
    await Promise.resolve();
    const settled = getMeetWriteGeneration("Gen Meet");
    await getMeetSchedule("Gen Meet");
    await getMeetData("Gen Meet" as any);
    expect(getMeetWriteGeneration("Gen Meet")).toBe(settled);
  });
});

describe("offline store metadata validation", () => {
  const STORE_KEY = "meetcal_offline_store";

  beforeEach(() => {
    clearStorage();
  });

  it("drops corrupt meet entries and keeps only what the index holds instead of throwing", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    storeItem(
      STORE_KEY,
      JSON.stringify({
        meets: {
          "Good Meet": {
            scheduleKey: "meetcal_schedule_Good Meet",
            athletesKey: "meetcal_athletes_Good Meet",
            liftingResultsKey: "meetcal_lifting_results_Good Meet",
            lastSyncTime: 5,
          },
          "Bare Meet": {},
          "Null Meet": null,
          "String Meet": "nope",
          "Array Meet": [],
        },
      }),
    );

    await expect(getMeetSchedule("Good Meet")).resolves.toEqual([]);
    await clearMeetData("New Meet" as never);
    const stored = JSON.parse(storedItem(STORE_KEY) ?? "{}");
    expect(Object.keys(stored.meets).sort()).toEqual(["Bare Meet", "Good Meet"]);
    expect(stored.meets["Good Meet"]).toEqual({ lastSyncTime: 5, athletesSyncedAt: 0 });
    expect(stored.meets["Bare Meet"]).toEqual({ lastSyncTime: 0, athletesSyncedAt: 0 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Dropped 3 malformed"));
    warn.mockRestore();
  });

  it("reads no meets when `meets` is not an object", async () => {
    storeItem(STORE_KEY, JSON.stringify({ meets: [] }));
    await expect(getMeetSchedule("Any Meet")).resolves.toEqual([]);
  });
});

describe("store index writes", () => {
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
  const storedMeetIds = () =>
    Object.keys(JSON.parse(storedItem("meetcal_offline_store") ?? "{}").meets ?? {}).sort();

  beforeEach(async () => {
    clearStorage();
    await initStore();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("keeps an entry another meet saved while a clear was in flight", async () => {
    await saveMeetAthletes("Old Meet", [athlete("Old Meet")] as never);
    const getAllKeys = AsyncStorage.getAllKeys as jest.Mock;
    let releaseListing!: () => void;
    const listingGate = new Promise<void>((resolve) => {
      releaseListing = resolve;
    });
    getAllKeys.mockImplementationOnce(async () => {
      await listingGate;
      return storedKeys();
    });

    const clearing = clearMeetData("Old Meet" as never);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await saveMeetAthletes("New Meet", [athlete("New Meet")] as never);
    releaseListing();
    await clearing;

    expect(storedMeetIds()).toEqual(["New Meet"]);
    await expect(getMeetData("New Meet" as never)).resolves.toMatchObject({
      athletes: [expect.objectContaining({ name: "Athlete New Meet" })],
    });
  });

  it("keeps what a meet saved while its own clear was in flight", async () => {
    await saveMeetAthletes("Reopened", [athlete("Old Roster")] as never);
    const removeItem = AsyncStorage.removeItem as jest.Mock;
    let releaseRemoval!: () => void;
    const removalGate = new Promise<void>((resolve) => {
      releaseRemoval = resolve;
    });
    let parked = false;
    removeItem.mockImplementationOnce(async (key: string) => {
      parked = true;
      await removalGate;
      removeStoredItem(key);
    });

    const clearing = clearMeetData("Reopened" as never);
    for (let i = 0; i < 20 && !parked; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(parked).toBe(true);
    const saving = saveMeetAthletes("Reopened", [athlete("New Roster")] as never);
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseRemoval();
    await Promise.all([clearing, saving]);

    await expect(getMeetData("Reopened" as never)).resolves.toMatchObject({
      athletes: [expect.objectContaining({ name: "Athlete New Roster" })],
    });
  });

  it("keeps an entry saved while the index is being created", async () => {
    clearStorage();
    await whileFirstReads(initStore, () => updateMeetEntry("Early Meet", () => ({ lastSyncTime: 1 })));
    expect(storedMeetIds()).toEqual(["Early Meet"]);
  });

  it("logs an index it could not create and lets the app start", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const disk = new Error("disk");
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(disk);
    await expect(initStore()).resolves.toBeUndefined();
    expect(error.mock.lastCall?.[1]).toBe(disk);
  });

  it("lands every entry of concurrent saves for different meets", async () => {
    await Promise.all(
      ["A", "B", "C", "D"].map((meet) => saveMeetAthletes(meet, [athlete(meet)] as never)),
    );

    expect(storedMeetIds()).toEqual(["A", "B", "C", "D"]);
  });

  it("keeps writing the index after one write failed", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    const setItem = AsyncStorage.setItem as jest.Mock;
    const realSetItem = setItem.getMockImplementation();
    let failedOnce = false;
    setItem.mockImplementation(async (key: string, value: string) => {
      if (key === "meetcal_offline_store" && !failedOnce) {
        failedOnce = true;
        throw new Error("SQLITE_BUSY");
      }
      storeItem(key, value);
    });
    try {
      await saveMeetAthletes("A", [athlete("A")] as never);
    } finally {
      setItem.mockImplementation(realSetItem);
    }
    await saveMeetAthletes("B", [athlete("B")] as never);

    expect(storedMeetIds()).toEqual(["B"]);
  });

  it("clears a meet's data by its fixed key names when its index entry is gone", async () => {
    storeItem("meetcal_schedule_Lost Meet", "[]");
    storeItem("meetcal_athletes_Lost Meet", "[]");
    storeItem(
      "meetcal_lifting_results_Lost Meet",
      JSON.stringify({ format: "deflate-base64-chunks-v1", chunks: 1 }),
    );
    storeItem("meetcal_lifting_results_Lost Meet__chunk_0", "abc");
    storeItem("meetcal_lifting_results_Lost Meet__chunk_4_g3", "stale");
    storeItem("meetcal_session_athletes_Lost%20Meet:1:Red", "[]");
    storeItem("meetcal_lifting_results_Lost Meet 2", "[]");

    await clearMeetData("Lost Meet" as never);

    expect(storedKeys().filter((k) => k.includes("Lost")).sort()).toEqual([
      "meetcal_lifting_results_Lost Meet 2",
    ]);
  });

  it("finds and clears meets that have data on disk but no index entry", async () => {
    await saveMeetAthletes("Indexed", [athlete("Indexed")] as never);
    storeItem("meetcal_schedule_Orphaned", "[]");
    storeItem("meetcal_lifting_results_Orphaned__chunk_0", "abc");

    const { meetIds } = await promised(storedMeets(["In Window"]));
    expect([...meetIds].sort()).toEqual(["In Window", "Indexed", "Orphaned"]);

    await clearAllMeetData();

    expect(storedKeys().filter((k) => k.includes("Orphaned"))).toEqual([]);
    expect(isStored("meetcal_athletes_Indexed")).toBe(false);
  });

  it("does not write the index back when reading it finds no valid payload", async () => {
    storeItem("meetcal_offline_store", "{truncated");
    const setItem = AsyncStorage.setItem as jest.Mock;
    setItem.mockClear();

    await expect(getMeetSchedule("Some Meet")).resolves.toEqual([]);
    expect(setItem.mock.calls.filter(([key]) => key === "meetcal_offline_store")).toHaveLength(0);

    await getMeetData("Some Meet" as never);

    const indexWrites = setItem.mock.calls.filter(([key]) => key === "meetcal_offline_store");
    expect(indexWrites).toHaveLength(0);
    expect(storedItem("meetcal_offline_store")).toBe("{truncated");
  });

  it("adds no entry on a read and removes the entry when the meet is cleared", async () => {
    await getMeetData("Only Read" as never);
    expect(storedMeetIds()).toEqual([]);

    await saveMeetAthletes("Opened", [athlete("Opened")] as never);
    expect(storedMeetIds()).toEqual(["Opened"]);
    await clearMeetData("Opened" as never);
    expect(storedMeetIds()).toEqual([]);
    expect(isStored("meetcal_athletes_Opened")).toBe(false);
  });
});
