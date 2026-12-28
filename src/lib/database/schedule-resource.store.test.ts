import AsyncStorage from "@react-native-async-storage/async-storage";

import { lastSyncedAt } from "@/lib/database/meet-data-reads";
import { UNCHANGED_SYNC_STAMP_INTERVAL_MS } from "@/lib/database/meet-data-saves";
import { primeScheduleCache, scheduleResource, storeRequired } from "@/lib/database/schedule-resource";
import { scheduleShapeProblem } from "@/lib/schedule-shape";
import { failNextWriteOf } from "@/test-support/stored";
import { rawStoredSchedule, storeSchedule } from "@/test-support/stored-schedule";
import type { Schedule } from "@/types/schedule";
import { mockMeetEventsMoved } from "@/test-support/mocked-calendar";
import { promised } from "@/test-support/promising";
import { getMeetSchedule } from "@/test-support/promised";

jest.mock("@/utils/calendar", () => jest.requireActual<typeof import("@/test-support/mocked-calendar")>("@/test-support/mocked-calendar").mockedCalendar());

const saturday = (startTime: string): Schedule => [
  {
    date: "Saturday, June 20",
    fullDate: "2026-06-20",
    sessions: [
      { id: "1", number: 1, startTime, weighInTime: "", platforms: [{ platform: "Red", weightClass: "71kg" }] },
    ],
  },
];

describe("storing a schedule", () => {
  beforeEach(() => AsyncStorage.clear());

  it("writes a changed schedule and leaves an unchanged one alone", async () => {
    const setItem = jest.mocked(AsyncStorage.setItem);
    const scheduleWrites = () => setItem.mock.calls.filter(([key]) => key.startsWith("meetcal_schedule_")).length;
    setItem.mockClear();

    await storeSchedule("Test Meet", saturday("10:00 AM"));
    expect(scheduleWrites()).toBe(1);
    await storeSchedule("Test Meet", saturday("10:00 AM"));
    expect(scheduleWrites()).toBe(1);
    await storeSchedule("Test Meet", saturday("1:00 PM"));
    expect(scheduleWrites()).toBe(2);
    await expect(getMeetSchedule("Test Meet")).resolves.toEqual(saturday("1:00 PM"));
  });

  it("replaces a schedule the launch had already started reading", async () => {
    await storeSchedule("Test Meet", saturday("10:00 AM"));
    primeScheduleCache("Test Meet");
    await storeSchedule("Test Meet", saturday("1:00 PM"));
    await expect(promised(scheduleResource.loadCached("Test Meet"))).resolves.toMatchObject({ data: saturday("1:00 PM") });
  });

  it("never replaces a stored schedule with an empty one", async () => {
    await storeSchedule("Test Meet", saturday("10:00 AM"));
    await storeSchedule("Test Meet", []);
    expect(rawStoredSchedule("Test Meet")).toEqual(saturday("10:00 AM"));
  });

  it("does not store an empty schedule when none is stored", async () => {
    await storeSchedule("Test Meet", []);
    expect(rawStoredSchedule("Test Meet")).toBeNull();
  });

  it("moves the last updated time when a later check finds the same schedule", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(1_000);
    await storeSchedule("Test Meet", saturday("10:00 AM"));
    now.mockReturnValue(1_000 + UNCHANGED_SYNC_STAMP_INTERVAL_MS);
    await storeSchedule("Test Meet", saturday("10:00 AM"));
    now.mockRestore();
    await expect(promised(lastSyncedAt("Test Meet"))).resolves.toBe(1_000 + UNCHANGED_SYNC_STAMP_INTERVAL_MS);
  });

  it("lists the meet again when an unchanged check finds its index entry was never written", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    failNextWriteOf("meetcal_offline_store");
    await storeSchedule("Test Meet", saturday("10:00 AM"));
    await expect(promised(lastSyncedAt("Test Meet"))).resolves.toBeNull();

    await storeSchedule("Test Meet", saturday("10:00 AM"));

    await expect(promised(lastSyncedAt("Test Meet"))).resolves.toEqual(expect.any(Number));
    warn.mockRestore();
  });
});

describe("a changed schedule moves calendar events", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    mockMeetEventsMoved.mockClear();
  });

  it("hands the stored and the new schedule over when the schedule changes", async () => {
    await storeSchedule("Test Meet", saturday("10:00 AM"));
    await storeSchedule("Test Meet", saturday("1:00 PM"));

    expect(mockMeetEventsMoved).toHaveBeenCalledTimes(1);
    expect(mockMeetEventsMoved).toHaveBeenCalledWith("Test Meet", saturday("10:00 AM"), saturday("1:00 PM"));
  });

  it("neither writes nor moves anything when the stored schedule could not be read but is the same", async () => {
    await storeSchedule("Test Meet", saturday("10:00 AM"));
    mockMeetEventsMoved.mockClear();
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const setItem = jest.mocked(AsyncStorage.setItem);
    setItem.mockClear();
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("disk"));

    await storeSchedule("Test Meet", saturday("10:00 AM"));

    expect(error).toHaveBeenCalledWith("Error getting meet schedule:", new Error("disk"));
    expect(setItem.mock.calls.filter(([key]) => key.startsWith("meetcal_schedule_"))).toEqual([]);
    expect(mockMeetEventsMoved).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("moves nothing for a meet's first schedule or an unchanged one", async () => {
    await storeSchedule("Test Meet", saturday("10:00 AM"));
    await storeSchedule("Test Meet", saturday("10:00 AM"));

    expect(mockMeetEventsMoved).not.toHaveBeenCalled();
  });

  it("still saves the schedule when moving calendar events fails", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockMeetEventsMoved.mockRejectedValueOnce(new Error("calendar busy"));
    await storeSchedule("Test Meet", saturday("10:00 AM"));
    await storeSchedule("Test Meet", saturday("1:00 PM"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    await expect(getMeetSchedule("Test Meet")).resolves.toEqual(saturday("1:00 PM"));
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("a stored schedule's shape", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it("keeps a schedule whose session has a blank or unparseable time", async () => {
    const schedule = [
      {
        date: "June 20, 2026",
        fullDate: "2026-06-20",
        sessions: [
          {
            id: "1",
            number: 1,
            startTime: "",
            weighInTime: "",
            platforms: [{ platform: "Red", weightClass: "60kg" }],
          },
          {
            id: "2",
            number: 2,
            startTime: "1:00 PM",
            weighInTime: "11:00 AM",
            platforms: [{ platform: "Blue", weightClass: "71kg" }],
          },
        ],
      },
    ] as any;

    await storeSchedule("Blank Time Meet", schedule);
    await expect(getMeetSchedule("Blank Time Meet")).resolves.toEqual(schedule);
  });

  it.each([
    ["a session with no id", { id: "", platforms: [] }],
    ["a session whose platforms are not a list", { id: "1", platforms: "Red" }],
  ])("shows but does not store %s, and says what is wrong with it", async (_label, session) => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const schedule = [
      {
        date: "June 20, 2026",
        fullDate: "2026-06-20",
        sessions: [{ number: 1, startTime: "9:00 AM", weighInTime: "7:00 AM", ...session }],
      },
    ] as unknown as Schedule;

    const result = await promised(scheduleResource.publishFresh(schedule, "Bad Meet"));

    expect(result.stored).toBe(false);
    await expect(promised(storeRequired(result))).rejects.toThrow(scheduleShapeProblem(schedule) ?? "no problem");
    expect(rawStoredSchedule("Bad Meet")).toBeNull();
    warn.mockRestore();
  });
});
