import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";

import { getMockSchedule, isMockedMeet } from "@/config/dev-mock-meet";
import type { MeetName } from "@/data/types/meet";
import { fetchApiSchedule } from "@/lib/api/meets-api";
import { createMutableResource, defaultIsEqual, type ResourceRevalidation } from "@/lib/data/mutable-resource";
import { getMeetSchedule } from "@/lib/database/meet-data-reads";
import { markMeetScheduleVerified, meetSaveRecorded } from "@/lib/database/meet-data-saves";
import { scheduleStorageKey } from "@/lib/database/offline-storage-keys";
import { getMeetWriteGeneration, inMeetTurn } from "@/lib/database/offline-store-index";
import { captureClearEpoch, isClearRunning, waitForClears, wasClearedSince } from "./offline-clears";
import { isOfflineCopy } from "./meet-package-health";
import { packageRevision } from "./meet-package-store";
import { storage, storedText } from "@/lib/device-storage";
import { promised } from "@/lib/effects";
import { devLog } from "@/lib/logger";
import { isSchedule, scheduleShapeProblem } from "@/lib/schedule-shape";
import type { Schedule } from "@/types/schedule";
import { refreshCalendarEvents } from "@/utils/calendar";

export const SCHEDULE_PRIME_TTL_MS = 10_000;

type SchedulePrime = {
  meet: string;
  generation: number;
  startedAt: number;
  read: Promise<Schedule>;
};

let schedulePrime: SchedulePrime | null = null;

export function primeScheduleCache(meet: string, now: number = Date.now()): void {
  const read = getMeetSchedule(meet);
  read.catch(() => undefined);
  schedulePrime = { meet, generation: getMeetWriteGeneration(meet), startedAt: now, read };
}

export function resetSchedulePrimeForTests(): void {
  schedulePrime = null;
}

function currentPrime(meet: string, now: number): SchedulePrime | null {
  const prime = schedulePrime;
  if (!prime || prime.meet !== meet) return null;
  const age = now - prime.startedAt;
  if (age < 0 || age > SCHEDULE_PRIME_TTL_MS || prime.generation !== getMeetWriteGeneration(meet)) {
    schedulePrime = null;
    return null;
  }
  return prime;
}

async function readPrime(prime: SchedulePrime): Promise<Schedule | null> {
  const schedule = await prime.read.catch(() => null);
  if (schedule === null || prime.generation !== getMeetWriteGeneration(prime.meet)) return null;
  return schedule;
}

const shownWithoutStoring = new WeakSet<Schedule>();

export async function fetchSchedule(meet: MeetName): Promise<Schedule> {
  if (__DEV__ && (await isMockedMeet(meet))) return getMockSchedule(meet);
  let isOvertakenByClear = isClearRunning(meet);
  for (;;) {
    await waitForClears(meet);
    const epoch = captureClearEpoch();
    const revision = packageRevision(meet);
    const schedule = await fetchApiSchedule(meet, revision);
    const isCleared = wasClearedSince(meet, epoch);
    if (!isCleared && packageRevision(meet) === revision) {
      if (isOvertakenByClear) shownWithoutStoring.add(schedule);
      return schedule;
    }
    isOvertakenByClear ||= isCleared;
  }
}

function storedSchedule(raw: string | null): Schedule | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isSchedule(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function moveCalendarEvents(meet: string, previous: Schedule, next: Schedule): void {
  refreshCalendarEvents(meet, previous, next).catch((error: unknown) => {
    console.warn("Calendar: could not move events to the new schedule", error);
  });
}

const scheduleStored = Effect.fnUntraced(function* (meet: string, schedule: Schedule) {
  if (isClearRunning(meet) || (yield* isOfflineCopy(meet))) return;
  const scheduleKey = scheduleStorageKey(meet);
  const next = JSON.stringify(schedule);
  const previous = yield* storedText(scheduleKey);
  if (previous !== next) {
    yield* storage(() => AsyncStorage.setItem(scheduleKey, next));
    const before = storedSchedule(previous);
    if (before) moveCalendarEvents(meet, before, schedule);
  }
  yield* meetSaveRecorded(meet, "schedule", () => ({ lastSyncTime: Date.now() }));
});

async function saveMeetSchedule(meet: string, schedule: Schedule): Promise<void> {
  const problem = scheduleShapeProblem(schedule);
  if (problem) throw new Error(problem);
  await promised(inMeetTurn(meet, scheduleStored(meet, schedule)));
}

export const scheduleResource = createMutableResource<Schedule, [MeetName]>({
  publicRead: true,
  getKey: (meet) => `schedule:${meet}`,
  requestScope: (meet) => `${captureClearEpoch()}:${packageRevision(meet)}`,
  loadCached: async (meet) => {
    const prime = currentPrime(meet, Date.now());
    const schedule =
      (prime && (await readPrime(prime))) || (await getMeetSchedule(meet));
    if (schedule.length === 0) {
      return null;
    }
    return {
      data: schedule,
      lastUpdatedAt: null,
    };
  },
  source: {
    kind: "plain",
    fetch: fetchSchedule,
    persist: async (data, meet) => {
      if (data.length === 0) {
        return null;
      }

      if (!shownWithoutStoring.has(data)) await saveMeetSchedule(meet, data);
      return { data, lastUpdatedAt: Date.now() };
    },
  },
  isEqual: defaultIsEqual,
  isPublishable: (data) => data.length > 0,
  keepCached: (_cached, fresh) => fresh.length === 0,
  markVerified: (meet) => markMeetScheduleVerified(meet),
});

export function requireStored(result: ResourceRevalidation<Schedule>): void {
  if (result.stored === false) throw result.storeError;
}

export function primeScheduleFetch(meet: string): void {
  scheduleResource.revalidate(meet).catch((error: unknown) => {
    devLog("Launch schedule read failed; the Schedule tab asks again", { meet, error });
  });
}
