import AsyncStorage from "@react-native-async-storage/async-storage";
import { clearMeetData } from "@/lib/database/meet-data-clears";
import { getMeetData, getMeetSchedule } from "@/lib/database/meet-data-reads";
import { initStore } from "@/lib/database/offline-store-index";
import { storeSchedule } from "@/test-support/stored-schedule";
import { clearStorage, storeItem } from "@/test-support/stored";
import { getMeetLiftingResults } from "@/test-support/promised";

let mockTrustedNow: () => Date | null = () => new Date();

jest.mock("@/lib/api/server-clock", () => ({
  getTrustedNow: () => mockTrustedNow(),
}));

describe("offline-store corrupt payload handling", () => {
  beforeEach(async () => {
    clearStorage();
    await initStore();
  });

  it.each([
    ["invalid JSON", "{\"not\": "],
    ["valid JSON that is not an array", "{\"sessions\":[]}"],
    ["a day with no sessions list", "[{\"date\":\"2026-06-20\",\"fullDate\":\"2026-06-20\"}]"],
    ["a session with no platforms list", "[{\"date\":\"2026-06-20\",\"fullDate\":\"2026-06-20\",\"sessions\":[{\"id\":\"1\",\"number\":1}]}]"],
  ])("reads no cached schedule when the payload is %s", async (_label, payload) => {
    await storeSchedule("Test Meet", [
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
    ] as never);
    storeItem("meetcal_schedule_Test Meet", payload);

    await expect(getMeetSchedule("Test Meet")).resolves.toEqual([]);
    await expect(
      getMeetData("Test Meet" as never).then((data) => data.schedule),
    ).resolves.toBeNull();
  });

  it("reads no cached schedule when the meet was never stored", async () => {
    await expect(getMeetSchedule("Unknown Meet")).resolves.toEqual([]);
  });

  it("survives a truncated store payload when clearing a meet", async () => {
    storeItem("meetcal_offline_store", "{\"meets\":");

    await expect(clearMeetData("Test Meet" as any)).resolves.toBeUndefined();
  });
});

describe("when a meet's stored data cannot be read", () => {
  const disk = new Error("disk I/O error");
  let logged: jest.SpyInstance;

  beforeEach(async () => {
    clearStorage();
    await initStore();
    logged = jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => logged.mockRestore());

  it("reads a damaged roster as empty and keeps the rest of the meet", async () => {
    storeItem("meetcal_athletes_Test Meet", "{damaged");

    await expect(getMeetData("Test Meet" as never)).resolves.toMatchObject({ athletes: [], schedule: null });
    expect(logged).toHaveBeenCalledWith("Error reading stored athletes:", expect.any(SyntaxError));
  });

  it("rejects the whole meet with the storage's own error when its index is unreadable", async () => {
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(disk);

    await expect(getMeetData("Test Meet" as never)).rejects.toBe(disk);
    expect(logged).toHaveBeenCalledWith("Error getting meet data:", disk);
  });

  it("answers with no schedule and no results", async () => {
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(disk).mockRejectedValueOnce(disk);

    await expect(getMeetSchedule("Test Meet")).resolves.toEqual([]);
    await expect(getMeetLiftingResults("Test Meet" as never)).resolves.toEqual([]);
    expect(logged.mock.calls).toEqual([
      ["Error getting meet schedule:", disk],
      ["Error getting meet lifting results:", disk],
    ]);
  });
});
