import { mockIsNetworkAvailable } from "@/test-support/mocked-network";
import AsyncStorage from "@react-native-async-storage/async-storage";

import type { MeetName } from "@/data/types/meet";
import { setApiTransportForTests } from "@/test-support/promised-transport";
import { ROSTER_PREFETCH_AFTER_FIRST_SCREEN_MS, ROSTER_PREFETCH_MAX_DEFER_MS } from "@/lib/database/meet-manager";
import { prefetchCriticalMeetData, warmMeetData } from "@/test-support/promised-prefetch";
import { athletesStorageKey } from "@/lib/database/offline-storage-keys";
import { deferred } from "@/test-support/async";
import { installMeetServer } from "@/test-support/meet-server";
import { apiFailure } from "@/test-support/recording-transport";
import { clearStorage, isStored, seedStorage, storedJson } from "@/test-support/stored";
import { subscribeTestUser } from "@/test-support/subscriber";
import { athleteRow } from "@/test-support/wire-rows";
import { clearMeetData, getMeetData, markMeetExplicitlyDownloaded } from "@/test-support/promised";

jest.mock("@/lib/networkUtils", () => jest.requireActual("@/test-support/mocked-network"));

const MEET = "Opened Meet" as MeetName;
const FULL_PREFETCH_DELAY_MS = 5000;
const CACHE_INFO_KEY = "@meet_cache_info";
const DOWNLOADS_KEY = "meetcal_explicit_meet_downloads";
const STORE_KEY = "meetcal_offline_store";
const SCHEDULE = [
  { date: "2026-06-20", meet: MEET, platform: "Red", session_id: 1, start_time: "09:00:00", weigh_in_time: "07:00:00", weight_class: "89" },
];

const refused = () => Promise.reject(apiFailure(500));

const serve = (server: Parameters<typeof installMeetServer>[0] = {}) =>
  installMeetServer({ schedule: () => SCHEDULE, roster: () => [athleteRow], ...server }, { retryReads: false });

const storedNames = async () => (await getMeetData(MEET)).athletes.map(({ name }) => name);

async function settled(work: Promise<unknown>): Promise<unknown> {
  let isRunning = true;
  const stop = () => {
    isRunning = false;
  };
  work.then(stop, stop);
  while (isRunning) await jest.advanceTimersByTimeAsync(1);
  return work;
}

const getItem = jest.mocked(AsyncStorage.getItem);
const readStored = getItem.getMockImplementation()!;

let logged: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers();
  clearStorage();
  subscribeTestUser();
  logged = jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  getItem.mockImplementation(readStored);
  setApiTransportForTests(null);
});

it("asks for the roster while the schedule is still on its way", async () => {
  const schedule = deferred<typeof SCHEDULE>();
  const { asked } = serve({ schedule: () => schedule.promise });
  const opening = prefetchCriticalMeetData(MEET);

  await jest.advanceTimersByTimeAsync(1);
  expect(asked().sort()).toEqual(["meets:athletesSessions", "meets:schedule"]);

  schedule.resolve(SCHEDULE);
  await settled(opening);
});

it("counts the meet as opened, and removes the oldest meet not downloaded", async () => {
  const opened = (lastAccessed: number) => ({ lastAccessed, size: 0 });
  seedStorage({
    [CACHE_INFO_KEY]: JSON.stringify({ totalSize: 0, meets: { Oldest: opened(1), Second: opened(2), Third: opened(3) } }),
    [athletesStorageKey("Oldest")]: "[]",
  });
  serve();

  await settled(prefetchCriticalMeetData(MEET));

  const { meets } = storedJson(CACHE_INFO_KEY) as { meets: Record<string, unknown> };
  expect(Object.keys(meets).sort()).toEqual([MEET, "Second", "Third"].sort());
  expect(isStored(athletesStorageKey("Oldest"))).toBe(false);
});

it("counts the roster's longest wait from the launch, not from a slow connection check", async () => {
  const { asked } = serve();
  const checkTakes = ROSTER_PREFETCH_MAX_DEFER_MS - 1000;
  mockIsNetworkAvailable.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(true), checkTakes)));
  const warming = warmMeetData(MEET, { rosterAfter: deferred<void>().promise });

  await jest.advanceTimersByTimeAsync(ROSTER_PREFETCH_MAX_DEFER_MS - 1);
  expect(asked()).toEqual(["meets:schedule"]);

  await jest.advanceTimersByTimeAsync(1);
  expect(asked()).toEqual(["meets:schedule", "meets:athletesSessions"]);
  await settled(warming);
});

it("keeps the roster waiting when a second launch of the meet waits for the first screen too", async () => {
  const { asked } = serve();
  const firstScreen = deferred<void>();
  const warming = warmMeetData(MEET, { rosterAfter: firstScreen.promise });
  const joining = warmMeetData(MEET, { rosterAfter: firstScreen.promise });

  await jest.advanceTimersByTimeAsync(ROSTER_PREFETCH_AFTER_FIRST_SCREEN_MS * 2);
  expect(asked()).toEqual(["meets:schedule"]);

  firstScreen.resolve();
  await jest.advanceTimersByTimeAsync(ROSTER_PREFETCH_AFTER_FIRST_SCREEN_MS);
  await settled(warming);
  await settled(joining);
  expect(asked()).toEqual(["meets:schedule", "meets:athletesSessions"]);
});

describe("the roster", () => {
  it("comes from the plain list when the one with sessions fails, and logs why", async () => {
    const lostConnection = new TypeError("Network request failed");
    serve({ roster: () => Promise.reject(lostConnection), plainRoster: () => [{ ...athleteRow, name: "Plain Athlete" }] });

    await settled(prefetchCriticalMeetData(MEET));

    await expect(storedNames()).resolves.toEqual(["Plain Athlete"]);
    const [message, { error }] = logged.mock.calls[0]!;
    expect(message).toBe("Error fetching athletes with session, falling back to fetchAthletes");
    expect(error).toBe(lostConnection);
  });

  it("may be unreadable without failing a meet whose schedule arrived", async () => {
    serve({ roster: refused, plainRoster: () => ({ nope: true }) as never });

    await settled(prefetchCriticalMeetData(MEET));

    expect((await getMeetData(MEET)).schedule).toHaveLength(1);
    await expect(storedNames()).resolves.toEqual([]);
  });

  it.each([
    ["at once", {}],
    ["after the first screen", { rosterAfter: Promise.resolve() }],
  ])("is still stored when its last sync cannot be read %s", async (_, options) => {
    serve();
    let failedReads = 0;
    getItem.mockImplementation(async (key) => {
      if (key !== STORE_KEY) return readStored(key);
      failedReads += 1;
      throw new Error("disk");
    });

    await settled(prefetchCriticalMeetData(MEET, options));
    getItem.mockImplementation(readStored);

    expect(failedReads).toBeGreaterThan(0);
    await expect(storedNames()).resolves.toEqual(["Athlete A"]);
  });
});

describe("the full download that follows for a downloaded meet", () => {
  const FAILED = "Deferred full meet prefetch failed:";

  beforeEach(() => markMeetExplicitlyDownloaded(MEET, true));

  it("logs why it failed", async () => {
    serve({ packageForMeet: refused });
    await settled(warmMeetData(MEET));
    await jest.advanceTimersByTimeAsync(FULL_PREFETCH_DELAY_MS);
    expect(logged).toHaveBeenCalledWith(FAILED, { meet: MEET, error: expect.objectContaining({ message: expect.stringContaining("meet_package") }) });
  });

  it("logs no failure when a clear stops it", async () => {
    let cleared: Promise<void> | undefined;
    serve({
      packageForMeet: async () => {
        cleared = clearMeetData(MEET);
        return Promise.reject(new Error("Network request failed"));
      },
    });
    await settled(warmMeetData(MEET));
    await jest.advanceTimersByTimeAsync(FULL_PREFETCH_DELAY_MS);
    await cleared;
    expect(logged).not.toHaveBeenCalledWith(FAILED, expect.anything());
  });

  it("does not start when the meet is cleared while it checks for the download", async () => {
    const { asked } = serve();
    await settled(warmMeetData(MEET));
    let cleared: Promise<void> | undefined;
    getItem.mockImplementation(async (key) => {
      if (key === DOWNLOADS_KEY) cleared ??= clearMeetData(MEET);
      return readStored(key);
    });

    await jest.advanceTimersByTimeAsync(FULL_PREFETCH_DELAY_MS);
    await cleared;
    await jest.advanceTimersByTimeAsync(FULL_PREFETCH_DELAY_MS);

    expect(cleared).toBeDefined();
    expect(asked()).not.toContain("meets:packageForMeet");
  });
});
