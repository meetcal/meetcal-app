import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { getMockSchedule, isMockedMeet } from "@/config/dev-mock-meet";
import type { MeetName } from "@/data/types/meet";
import { meetSchedule } from "@/lib/api/meets-api";
import { createMutableResource, defaultIsEqual, type ResourceRevalidation } from "@/lib/data/mutable-resource";
import { storedScheduleOrEmpty } from "@/lib/database/meet-data-reads";
import { meetSaveRecorded, scheduleVerified } from "@/lib/database/meet-data-saves";
import { scheduleStorageKey } from "@/lib/database/offline-storage-keys";
import { getMeetWriteGeneration, inMeetTurn } from "@/lib/database/offline-store-index";
import { StorageFailed, storage, storedText } from "@/lib/device-storage";
import { bugsAsFailures, caught, thrownError } from "@/lib/effects";
import { devLog } from "@/lib/logger";
import { isSchedule, scheduleShapeProblem } from "@/lib/schedule-shape";
import type { Schedule } from "@/types/schedule";
import { refreshCalendarEvents } from "@/utils/calendar";

export const SCHEDULE_PRIME_TTL_MS = 10_000;

type SchedulePrime = {
  meet: string;
  generation: number;
  startedAt: number;
  read: Fiber.Fiber<Schedule>;
};

let schedulePrime: SchedulePrime | null = null;

export function primeScheduleCache(meet: string, now: number = Date.now()): void {
  const read = Effect.runFork(storedScheduleOrEmpty(meet));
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

const primedSchedule = Effect.fnUntraced(function* (prime: SchedulePrime) {
  const schedule = yield* Fiber.join(prime.read).pipe(bugsAsFailures, Effect.catch(() => Effect.succeed(null)));
  return prime.generation === getMeetWriteGeneration(prime.meet) ? schedule : null;
});

const latestSchedule = Effect.fnUntraced(function* (meet: MeetName) {
  if (yield* isMockedMeet(meet)) return getMockSchedule(meet);
  return yield* meetSchedule(meet);
});

function storedSchedule(raw: string | null): Schedule | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isSchedule(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function moveCalendarEvents(meet: string, previousRaw: string | null, next: Schedule): void {
  const previous = storedSchedule(previousRaw);
  if (!previous) return;
  refreshCalendarEvents(meet, previous, next).catch((error: unknown) => {
    console.warn("Calendar: could not move events to the new schedule", error);
  });
}

const scheduleStored = Effect.fnUntraced(function* (meet: string, schedule: Schedule) {
  const scheduleKey = scheduleStorageKey(meet);
  const next = JSON.stringify(schedule);
  const previous = yield* storedText(scheduleKey);
  if (previous !== next) {
    yield* storage(() => AsyncStorage.setItem(scheduleKey, next));
    moveCalendarEvents(meet, previous, schedule);
  }
  yield* meetSaveRecorded(meet, "schedule", () => ({ lastSyncTime: Date.now() }));
});

class ScheduleMalformed extends Data.TaggedError("ScheduleMalformed")<{ message: string }> {}

const scheduleSaved = Effect.fnUntraced(function* (meet: string, schedule: Schedule) {
  const problem = scheduleShapeProblem(schedule);
  if (problem) return yield* new ScheduleMalformed({ message: problem });
  yield* inMeetTurn(meet, scheduleStored(meet, schedule));
});

const cachedSchedule = Effect.fnUntraced(function* (meet: MeetName) {
  const prime = currentPrime(meet, Date.now());
  const schedule = (prime && (yield* primedSchedule(prime))) || (yield* storedScheduleOrEmpty(meet));
  return schedule.length === 0 ? null : { data: schedule, lastUpdatedAt: null };
});

export const scheduleResource = createMutableResource<Schedule, [MeetName]>({
  publicRead: true,
  getKey: (meet) => `schedule:${meet}`,
  loadCached: cachedSchedule,
  source: {
    kind: "plain",
    fetch: latestSchedule,
    persist: (data, meet) =>
      data.length === 0
        ? Effect.succeed(null)
        : scheduleSaved(meet, data).pipe(Effect.map(() => ({ data, lastUpdatedAt: Date.now() }))),
  },
  isEqual: defaultIsEqual,
  isPublishable: (data) => data.length > 0,
  keepCached: (_cached, fresh) => fresh.length === 0,
  markVerified: (meet) => scheduleVerified(meet),
});

export const storeRequired = ({ stored, storeError }: ResourceRevalidation<Schedule>): Effect.Effect<void, StorageFailed> =>
  stored === false ? Effect.fail(new StorageFailed(caught(storeError))) : Effect.void;

export function primeScheduleFetch(meet: string): void {
  Effect.runFork(
    scheduleResource.revalidate(meet).pipe(
      Effect.catch((failure) =>
        Effect.sync(() => devLog("Launch schedule read failed; the Schedule tab asks again", { meet, error: thrownError(failure) })),
      ),
    ),
  );
}
