import { readLatestSchedule } from "@/lib/database/latest-schedule";
import { getMeetData } from "@/lib/database/meet-data-reads";
import { fetchSchedule } from "@/lib/database/queries";
import type { Schedule } from "@/types/schedule";

jest.mock("@/lib/database/queries", () => ({ fetchSchedule: jest.fn() }));
jest.mock("@/lib/database/meet-data-reads", () => ({ getMeetData: jest.fn() }));

const MEET = "2026 Test Open";
const SCHEDULE: Schedule = [{ date: "June 20, 2026", fullDate: "2026-06-20", sessions: [] }];

describe("readLatestSchedule", () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it("answers the fetched schedule as current", async () => {
    jest.mocked(fetchSchedule).mockResolvedValueOnce(SCHEDULE);
    await expect(readLatestSchedule(MEET)).resolves.toEqual({ schedule: SCHEDULE, isCurrent: true });
  });

  it("answers the cached schedule, not as current, when the fetch fails", async () => {
    jest.mocked(fetchSchedule).mockRejectedValueOnce(new Error("offline"));
    jest.mocked(getMeetData).mockResolvedValueOnce({ schedule: SCHEDULE } as never);
    await expect(readLatestSchedule(MEET)).resolves.toEqual({ schedule: SCHEDULE, isCurrent: false });
  });

  it("answers an empty schedule when there is no cached copy either", async () => {
    jest.mocked(fetchSchedule).mockRejectedValueOnce(new Error("offline"));
    jest.mocked(getMeetData).mockRejectedValueOnce(new Error("no storage"));
    await expect(readLatestSchedule(MEET)).resolves.toEqual({ schedule: [], isCurrent: false });
  });
});
