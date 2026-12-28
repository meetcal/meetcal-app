import AsyncStorage from "@react-native-async-storage/async-storage";
import { captureClearEpoch } from "@/lib/database/offline-clears";
import { getMeetWriteGeneration, offlineStoreReady } from "@/lib/database/offline-store-index";
import { promised } from "@/test-support/promising";
import { itemAt } from "@/test-support/checked-access";
import { storeSchedule } from "@/test-support/stored-schedule";
import { clearStorage, failNextWriteOf, storeItem, storedItem, storedKeys } from "@/test-support/stored";
import { clearMeetData, getMeetAthletesSyncedAt, getMeetData, getMeetSchedule, getMeetLiftingResults, getSessionAthletesFromMeetCache, markMeetAthletesCurrent, markMeetScheduleVerified, saveMeetAthletes, saveMeetLiftingResults, saveSessionAthletes } from "@/test-support/promised";

let mockTrustedNow: () => Date | null = () => new Date();

jest.mock("@/lib/api/server-clock", () => ({
  getTrustedNow: () => mockTrustedNow(),
}));

describe("offline-store athlete lifting results", () => {
  beforeEach(async () => {
    clearStorage();
    await promised(offlineStoreReady);
  });

  it("skips rewriting the roster blob when the payload is unchanged", async () => {
    const roster = [
      {
        memberId: "123",
        name: "Jane Doe",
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
          startTime: "10:00 AM",
          weighInTime: "8:00 AM",
        },
      },
    ];

    await saveMeetAthletes("Test Meet", roster as any);

    const setItem = AsyncStorage.setItem as jest.Mock;
    const setMany = AsyncStorage.setMany as jest.Mock;
    setItem.mockClear();
    setMany.mockClear();

    await saveMeetAthletes("Test Meet", roster as any);

    expect(
      setItem.mock.calls.filter(([key]) =>
        String(key).startsWith("meetcal_athletes_"),
      ),
    ).toHaveLength(0);
    expect(setMany).not.toHaveBeenCalled();
    expect(
      setItem.mock.calls.some(([key]) => String(key) === "meetcal_offline_store"),
    ).toBe(true);

    const meetData = await getMeetData("Test Meet" as any);
    expect(meetData.athletes).toHaveLength(1);
    await expect(
      getSessionAthletesFromMeetCache("Test Meet" as any, 4, "Red"),
    ).resolves.toHaveLength(1);
  });

  it("replaces malformed cached roster rows with the fresh athletes", async () => {
    const athlete = {
      memberId: "123", name: "Jane Doe", age: 25, club: "Club",
      gender: "Women", weightClass: "71kg", entryTotal: 200, adaptive: false,
    };
    await saveMeetAthletes("Test Meet", [athlete]);
    storeItem("meetcal_athletes_Test Meet", JSON.stringify([
      null, { ...athlete, name: 123 }, athlete,
    ]));
    expect((await getMeetData("Test Meet")).athletes).toEqual([athlete]);
    await expect(saveMeetAthletes("Test Meet", [athlete])).resolves.toBe(true);
    expect(JSON.parse(storedItem("meetcal_athletes_Test Meet")!)).toEqual([athlete]);
  });

  it("never replaces a stored roster with an empty one", async () => {
    const athlete = {
      memberId: "123", name: "Jane Doe", age: 25, club: "Club",
      gender: "Women", weightClass: "71kg", entryTotal: 200, adaptive: false,
      session: { number: 4, platform: "Red", date: "2099-06-20", startTime: "9:00 AM", weighInTime: "7:00 AM" },
    };
    await saveMeetAthletes("Test Meet", [athlete] as never);
    const syncedAt = (await getMeetData("Test Meet" as any)).athletesSyncedAt;
    const rosterPayload = storedItem("meetcal_athletes_Test Meet");

    await expect(saveMeetAthletes("Test Meet", [])).resolves.toBe(false);

    expect(storedItem("meetcal_athletes_Test Meet")).toBe(rosterPayload);
    const meetData = await getMeetData("Test Meet" as any);
    expect(meetData.athletes).toHaveLength(1);
    expect(meetData.athletesSyncedAt).toBe(syncedAt);
    await expect(
      getSessionAthletesFromMeetCache("Test Meet" as any, 4, "Red"),
    ).resolves.toHaveLength(1);
  });

  it("never writes an empty answer over a session's athletes", async () => {
    const athlete = {
      memberId: "123", name: "Jane Doe", age: 25, club: "Club",
      gender: "Women", weightClass: "71kg", entryTotal: 200, adaptive: false,
      session: { number: 4, platform: "Red" },
    };
    await saveSessionAthletes("Test Meet", 4, "Red", [athlete] as never, captureClearEpoch());
    const sessionKey = storedKeys().find((key) =>
      key.includes("session_athletes") && key.endsWith(":4:red"),
    );
    expect(sessionKey).toBeDefined();
    const payload = storedItem(sessionKey!);

    await saveSessionAthletes("Test Meet", 4, "Red", [], captureClearEpoch());

    expect(storedItem(sessionKey!)).toBe(payload);
    await expect(
      getSessionAthletesFromMeetCache("Test Meet" as any, 4, "Red"),
    ).resolves.toHaveLength(1);
  });

  it("never replaces stored results with none", async () => {
    await saveMeetLiftingResults("Test Meet", [{ name: "Jane Doe" }] as never);

    await saveMeetLiftingResults("Test Meet", []);

    await expect(getMeetLiftingResults("Test Meet")).resolves.toEqual([{ name: "Jane Doe" }]);
  });

  it("counts a roster as saved when only the time of the save could not be recorded", async () => {
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    failNextWriteOf("meetcal_offline_store");

    await expect(saveMeetAthletes("Test Meet", [{ name: "Jane Doe" }] as never)).resolves.toBe(true);

    expect(storedItem("meetcal_athletes_Test Meet")).toBe('[{"name":"Jane Doe"}]');
    expect(warned).toHaveBeenCalledWith(
      "Saved athletes payload but failed to update store metadata:",
      expect.objectContaining({ message: "SQLITE_FULL" }),
    );
    warned.mockRestore();
  });

  it("fails a results save whose time could not be recorded, since an older copy of the event would still count as newer", async () => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    failNextWriteOf("meetcal_offline_store");

    await expect(saveMeetLiftingResults("Test Meet", [{ name: "Jane Doe" }] as never)).rejects.toThrow("SQLITE_FULL");

    logged.mockRestore();
  });

  it("marks a roster current in the meet's turn, so a clear under way cannot be undone", async () => {
    const before = getMeetWriteGeneration("Test Meet");
    const marking = markMeetAthletesCurrent("Test Meet");

    expect(getMeetWriteGeneration("Test Meet")).not.toBe(before);
    await marking;
  });

  it("lists a stored schedule in the meet's turn, so a clear under way cannot be undone", async () => {
    storeItem("meetcal_schedule_Unlisted Meet", "[]");
    const before = getMeetWriteGeneration("Unlisted Meet");

    await expect(markMeetScheduleVerified("Unlisted Meet")).resolves.toBe(true);
    expect(getMeetWriteGeneration("Unlisted Meet")).not.toBe(before);
  });

  it("stores an empty roster when nothing was stored before", async () => {
    await expect(saveMeetAthletes("Empty Meet", [])).resolves.toBe(true);
    expect(storedItem("meetcal_athletes_Empty Meet")).toBe("[]");
  });

  it("writes the roster blob again once the payload actually changes", async () => {
    const base = {
      memberId: "123",
      name: "Jane Doe",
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
        startTime: "10:00 AM",
        weighInTime: "8:00 AM",
      },
    };

    await saveMeetAthletes("Test Meet", [base] as any);

    const setMany = AsyncStorage.setMany as jest.Mock;
    setMany.mockClear();

    await saveMeetAthletes("Test Meet", [
      { ...base, entryTotal: 205 },
    ] as any);

    expect(setMany).toHaveBeenCalled();
    const meetData = await getMeetData("Test Meet" as any);
    expect(itemAt(meetData.athletes, 0).entryTotal).toBe(205);
  });

  it("hydrates schedules from the out-of-line schedule key", async () => {
    const schedule = [
      {
        date: "2026-06-20",
        fullDate: "2026-06-20",
        sessions: [
          {
            id: "Test Meet-1-Red",
            number: 1,
            startTime: "10:00 AM",
            weighInTime: "8:00 AM",
            platforms: [
              {
                platform: "Red",
                weightClass: "71kg",
                platformStartTime: "10:00 AM",
              },
            ],
          },
        ],
      },
    ] as any;

    await storeSchedule("Test Meet", schedule);

    await expect(getMeetSchedule("Test Meet")).resolves.toEqual(schedule);
  });

  it("reads a schedule without touching the roster or writing the index", async () => {
    await storeSchedule("Test Meet", [
      {
        date: "2026-06-20",
        fullDate: "2026-06-20",
        sessions: [{ id: "Test Meet-1-Red", number: 1, startTime: "", weighInTime: "", platforms: [] }],
      },
    ] as never);
    const getItem = AsyncStorage.getItem as jest.Mock;
    const setItem = AsyncStorage.setItem as jest.Mock;
    getItem.mockClear();
    setItem.mockClear();

    await expect(getMeetSchedule("Test Meet")).resolves.toHaveLength(1);
    await expect(getMeetSchedule("Never Stored")).resolves.toEqual([]);

    expect(getItem.mock.calls.map(([key]) => key)).not.toContain("meetcal_athletes_Test Meet");
    expect(setItem).not.toHaveBeenCalled();
  });

  it.each(["{invalid-json", "[null]"])(
    "reads and clears session athletes with session cache %s", async (sessionPayload) => {
    await saveMeetAthletes("Test Meet", [
      {
        memberId: "123",
        name: "Jane Doe",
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
          startTime: "10:00 AM",
          weighInTime: "8:00 AM",
        },
      },
      {
        memberId: "456",
        name: "John Doe",
        age: 27,
        club: "Club",
        gender: "Men",
        weightClass: "89kg",
        entryTotal: 300,
        adaptive: false,
        session: {
          number: 5,
          platform: "Blue",
          date: "2026-06-20",
          startTime: "12:00 PM",
          weighInTime: "10:00 AM",
        },
      },
    ]);

    const sessionKey = storedKeys().find((key) => key.includes("session_athletes") && key.endsWith(":4:red"));
    expect(sessionKey).toBeDefined();
    storeItem(sessionKey!, sessionPayload);

    const redSession = await getSessionAthletesFromMeetCache(
      "Test Meet" as any,
      4,
      "Red",
    );
    expect(redSession).toHaveLength(1);
    expect(itemAt(redSession, 0).name).toBe("Jane Doe");

    await clearMeetData("Test Meet" as any);

    await expect(
      getSessionAthletesFromMeetCache("Test Meet" as any, 4, "Red"),
    ).resolves.toEqual([]);
  });
});

describe("roster freshness stamp", () => {
  beforeEach(async () => {
    clearStorage();
    await promised(offlineStoreReady);
  });

  it("is set by roster writes and left alone by schedule writes", async () => {
    const nowSpy = jest.spyOn(Date, "now");
    nowSpy.mockReturnValue(1_000);
    await saveMeetAthletes("Test Meet", [{ name: "A", meet: "Test Meet" }] as any);
    nowSpy.mockReturnValue(9_000);
    await storeSchedule("Test Meet", [
      {
        date: "2026-06-20",
        fullDate: "2026-06-20",
        sessions: [{ id: "s1", number: 1, startTime: "10:00 AM", weighInTime: "8:00 AM", platforms: [] }],
      },
    ] as any);
    nowSpy.mockRestore();

    const meetData = await getMeetData("Test Meet" as any);
    expect(meetData.lastSyncTime).toBe(9_000);
    expect(meetData.athletesSyncedAt).toBe(1_000);
    await expect(getMeetAthletesSyncedAt("Test Meet")).resolves.toBe(1_000);
    await expect(getMeetAthletesSyncedAt("Other Meet")).resolves.toBe(0);
  });
});

describe("schedule sync stamp (#397)", () => {
  const SCHEDULE = [
    {
      date: "June 20, 2026",
      fullDate: "2026-06-20",
      sessions: [
        { id: "1", number: 1, startTime: "9:00 AM", weighInTime: "7:00 AM", platforms: [{ platform: "Red", weightClass: "60kg" }] },
      ],
    },
  ] as any;

  beforeEach(async () => {
    clearStorage();
    await promised(offlineStoreReady);
  });

  it("restamps a checked, unchanged schedule only once the stamp is old enough", async () => {
    await storeSchedule("Stamp Meet", SCHEDULE);
    const savedAt = (await getMeetData("Stamp Meet" as never)).lastSyncTime;

    await expect(markMeetScheduleVerified("Stamp Meet", savedAt + 60_000, 15 * 60_000)).resolves.toBe(false);
    expect((await getMeetData("Stamp Meet" as never)).lastSyncTime).toBe(savedAt);

    await expect(markMeetScheduleVerified("Stamp Meet", savedAt + 15 * 60_000, 15 * 60_000)).resolves.toBe(true);
    expect((await getMeetData("Stamp Meet" as never)).lastSyncTime).toBe(savedAt + 15 * 60_000);
  });

  it("waits a quarter of an hour between stamps unless told otherwise", async () => {
    await storeSchedule("Stamp Meet", SCHEDULE);
    const savedAt = (await getMeetData("Stamp Meet" as never)).lastSyncTime;

    await expect(markMeetScheduleVerified("Stamp Meet", savedAt + 15 * 60_000 - 1)).resolves.toBe(false);
    await expect(markMeetScheduleVerified("Stamp Meet", savedAt + 15 * 60_000)).resolves.toBe(true);
  });

  it("does not rewind a newer stamp a save wrote while the check waited", async () => {
    await storeSchedule("Stamp Meet", SCHEDULE);
    const index = JSON.parse(storedItem("meetcal_offline_store")!);
    const savedAt: number = index.meets["Stamp Meet"].lastSyncTime;
    const stale = JSON.parse(JSON.stringify(index));
    stale.meets["Stamp Meet"].lastSyncTime = savedAt - 60 * 60_000;
    jest.mocked(AsyncStorage.getItem).mockImplementationOnce(async () => JSON.stringify(stale));

    await expect(markMeetScheduleVerified("Stamp Meet", savedAt - 1, 15 * 60_000)).resolves.toBe(false);
    expect((await getMeetData("Stamp Meet" as never)).lastSyncTime).toBe(savedAt);
  });

  it("does not create an entry for a meet with nothing stored", async () => {
    await expect(markMeetScheduleVerified("Unknown Meet")).resolves.toBe(false);
    expect(JSON.parse(storedItem("meetcal_offline_store") ?? "{}").meets?.["Unknown Meet"]).toBeUndefined();
  });

  it("reads the schedule without the roster", async () => {
    await storeSchedule("Stamp Meet", SCHEDULE);
    const getItem = jest.mocked(AsyncStorage.getItem);
    getItem.mockClear();
    await getMeetSchedule("Stamp Meet");
    const keys = getItem.mock.calls.map(([key]) => key);
    expect(keys.some((key) => /athlete/i.test(String(key)))).toBe(false);
  });
});
