import { readLatestSchedule } from "@/lib/database/latest-schedule";
import { scheduleResource } from "@/lib/database/schedule-resource";
import type { Schedule } from "@/types/schedule";

jest.mock("@/lib/database/schedule-resource", () => ({
  scheduleResource: { revalidate: jest.fn(), loadCached: jest.fn() },
}));

const MEET = "2026 Test Open";
const SCHEDULE: Schedule = [{ date: "June 20, 2026", fullDate: "2026-06-20", sessions: [] }];

describe("readLatestSchedule", () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it("answers the fetched schedule as current", async () => {
    jest.mocked(scheduleResource.revalidate).mockResolvedValueOnce({ data: SCHEDULE, changed: true, lastUpdatedAt: 1, source: "network" });
    await expect(readLatestSchedule(MEET)).resolves.toEqual({ schedule: SCHEDULE, isCurrent: true });
  });

  it("answers the cached schedule, not as current, when the fetch fails", async () => {
    jest.mocked(scheduleResource.revalidate).mockRejectedValueOnce(new Error("offline"));
    jest.mocked(scheduleResource.loadCached).mockResolvedValueOnce({ data: SCHEDULE, lastUpdatedAt: 1 });
    await expect(readLatestSchedule(MEET)).resolves.toEqual({ schedule: SCHEDULE, isCurrent: false });
  });

  it("answers an empty schedule when there is no cached copy either", async () => {
    jest.mocked(scheduleResource.revalidate).mockRejectedValueOnce(new Error("offline"));
    jest.mocked(scheduleResource.loadCached).mockRejectedValueOnce(new Error("no storage"));
    await expect(readLatestSchedule(MEET)).resolves.toEqual({ schedule: [], isCurrent: false });
  });
});
