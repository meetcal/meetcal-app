import type { MeetName } from "@/data/types/meet";
import type { Schedule } from "@/types/schedule";
import {
  primeScheduleCache,
  primeScheduleFetch,
  resetSchedulePrimeForTests,
  SCHEDULE_PRIME_TTL_MS,
  scheduleResource,
} from "@/lib/database/schedule-resource";
import { deferred } from "@/test-support/async";
import { mockServerSchedule, mockStoredSchedule } from "@/test-support/mocked-schedules";
import { promised } from "@/test-support/promising";

const mockGenerations = new Map<string, number>();

jest.mock("@/lib/database/meet-data-reads", () => jest.requireActual<typeof import("@/test-support/mocked-schedules")>("@/test-support/mocked-schedules").mockedScheduleReads);
jest.mock("@/lib/database/offline-store-index", () => ({
  ...jest.requireActual("@/lib/database/offline-store-index"),
  getMeetWriteGeneration: (meet: string) => mockGenerations.get(meet) ?? 0,
}));
jest.mock("@/lib/api/meets-api", () => jest.requireActual<typeof import("@/test-support/mocked-schedules")>("@/test-support/mocked-schedules").mockedScheduleRequests);

const MEET = "Primed Meet" as MeetName;

function day(label: string): Schedule {
  return [
    {
      date: label,
      fullDate: "2099-01-01",
      sessions: [
        {
          id: `${label}-1`,
          number: 1,
          startTime: "8:00 AM",
          weighInTime: "6:00 AM",
          platforms: [{ platform: "Red", weightClass: "Red class" }],
        },
      ],
    },
  ];
}

const bumpWrites = (meet: string) => mockGenerations.set(meet, (mockGenerations.get(meet) ?? 0) + 1);

describe("schedule resource priming", () => {
  const T0 = Date.parse("2026-06-20T12:00:00.000Z");

  beforeEach(() => {
    jest.useFakeTimers({ now: T0 });
    mockStoredSchedule.mockReset();
    mockGenerations.clear();
    resetSchedulePrimeForTests();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("hands the cache read the schedule the launch already started reading", async () => {
    const stored = day("Primed");
    const read = deferred<Schedule>();
    mockStoredSchedule.mockReturnValueOnce(read.promise);

    primeScheduleCache(MEET);
    expect(mockStoredSchedule).toHaveBeenCalledTimes(1);

    const cached = promised(scheduleResource.loadCached(MEET));
    read.resolve(stored);
    await expect(cached).resolves.toEqual({ data: stored, lastUpdatedAt: null });
    expect(mockStoredSchedule).toHaveBeenCalledTimes(1);
  });

  it("serves every reader of the meet while the prime is current", async () => {
    mockStoredSchedule.mockResolvedValue(day("Primed"));
    primeScheduleCache(MEET);

    await promised(scheduleResource.loadCached(MEET));
    await promised(scheduleResource.loadCached(MEET));
    expect(mockStoredSchedule).toHaveBeenCalledTimes(1);
  });

  it("reads another meet from the store", async () => {
    mockStoredSchedule.mockResolvedValueOnce(day("Primed"));
    mockStoredSchedule.mockResolvedValueOnce(day("Other"));
    primeScheduleCache(MEET);

    const cached = await promised(scheduleResource.loadCached("Other Meet" as MeetName));
    expect(cached?.data[0]?.date).toBe("Other");
    expect(mockStoredSchedule).toHaveBeenLastCalledWith("Other Meet");
  });

  it("does not trust a prime once the meet has been written since it started", async () => {
    mockStoredSchedule.mockResolvedValueOnce(day("Before the write"));
    primeScheduleCache(MEET);
    bumpWrites(MEET);
    mockStoredSchedule.mockResolvedValueOnce(day("After the write"));

    const cached = await promised(scheduleResource.loadCached(MEET));
    expect(cached?.data[0]?.date).toBe("After the write");
    expect(mockStoredSchedule).toHaveBeenCalledTimes(2);
  });

  it("does not trust a prime whose read overlapped a write that began after it was handed out", async () => {
    const read = deferred<Schedule>();
    mockStoredSchedule.mockReturnValueOnce(read.promise);
    primeScheduleCache(MEET);

    const cached = promised(scheduleResource.loadCached(MEET));
    bumpWrites(MEET);
    mockStoredSchedule.mockResolvedValueOnce(day("After the write"));
    read.resolve(day("Before the write"));

    await expect(cached).resolves.toMatchObject({ data: day("After the write") });
  });

  it("expires after its time to live", async () => {
    mockStoredSchedule.mockResolvedValueOnce(day("Old prime"));
    primeScheduleCache(MEET);
    jest.setSystemTime(T0 + SCHEDULE_PRIME_TTL_MS + 1);
    mockStoredSchedule.mockResolvedValueOnce(day("Fresh read"));

    const cached = await promised(scheduleResource.loadCached(MEET));
    expect(cached?.data[0]?.date).toBe("Fresh read");
  });

  it("falls back to the store when the primed read fails", async () => {
    mockStoredSchedule.mockRejectedValueOnce(new Error("read failed"));
    primeScheduleCache(MEET);
    mockStoredSchedule.mockResolvedValueOnce(day("Retried"));

    const cached = await promised(scheduleResource.loadCached(MEET));
    expect(cached?.data[0]?.date).toBe("Retried");
  });

  it("reports no cache for a primed empty schedule, as for a stored one", async () => {
    mockStoredSchedule.mockResolvedValueOnce([]);
    primeScheduleCache(MEET);

    await expect(promised(scheduleResource.loadCached(MEET))).resolves.toBeNull();
    expect(mockStoredSchedule).toHaveBeenCalledTimes(1);
  });
});

describe("launch schedule read", () => {
  beforeEach(() => {
    jest.useRealTimers();
    mockStoredSchedule.mockReset();
    mockGenerations.clear();
    resetSchedulePrimeForTests();
    mockServerSchedule.mockReset();
  });

  it("starts the network read at launch, and the Schedule tab joins it instead of sending its own", async () => {
    const answer = deferred<Schedule>();
    mockServerSchedule.mockReturnValue(answer.promise);
    mockStoredSchedule.mockResolvedValue([]);
    const listener = jest.fn();
    const unsubscribe = scheduleResource.subscribe(scheduleResource.getKey(MEET), listener);

    primeScheduleFetch(MEET);
    await Promise.resolve();
    const tab = promised(scheduleResource.revalidateWithCached(null, MEET));
    answer.resolve(day("Saturday"));

    await expect(tab).resolves.toMatchObject({ data: day("Saturday"), changed: true });
    expect(mockServerSchedule).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ data: day("Saturday") }));
    unsubscribe();
  });

  it("leaves a failed launch read for the tab to retry, and logs why it failed", async () => {
    const failure = new Error("Network request failed");
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    mockServerSchedule.mockRejectedValueOnce(failure).mockResolvedValueOnce(day("Sunday"));
    mockStoredSchedule.mockResolvedValue([]);

    primeScheduleFetch(MEET);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(promised(scheduleResource.revalidateWithCached(null, MEET))).resolves.toMatchObject({ data: day("Sunday") });
    expect(mockServerSchedule).toHaveBeenCalledTimes(2);
    expect(log.mock.calls[0]?.[1]?.error).toBe(failure);
    log.mockRestore();
  });
});
