import AsyncStorage from "@react-native-async-storage/async-storage";

import { getMockSchedule, isMockedMeet } from "@/config/dev-mock-meet";
import type { MeetName } from "@/data/types/meet";
import { fetchApiSchedule } from "@/lib/api/meets-api";
import { createMutableResource, defaultIsEqual, type ResourceRevalidation } from "@/lib/data/mutable-resource";
import { getMeetSchedule } from "@/lib/database/meet-data-reads";
import { markMeetScheduleVerified } from "@/lib/database/meet-data-saves";
import {
  ATHLETES_KEY_PREFIX,
  LIFTING_RESULTS_KEY_PREFIX,
  SCHEDULE_KEY_PREFIX,
} from "@/lib/database/offline-storage-keys";
import { getMeetWriteGeneration, meetDataWrites, updateStore } from "@/lib/database/offline-store-index";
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

async function fetchSchedule(meet: MeetName): Promise<Schedule> {
  if (__DEV__ && (await isMockedMeet(meet))) return getMockSchedule(meet);
  return fetchApiSchedule(meet);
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

function moveCalendarEvents(meet: string, previousRaw: string | null, next: Schedule): void {
  const previous = storedSchedule(previousRaw);
  if (!previous) return;
  refreshCalendarEvents(meet, previous, next).catch((error: unknown) => {
    console.warn("Calendar: could not move events to the new schedule", error);
  });
}

async function saveMeetSchedule(meet: string, schedule: Schedule): Promise<void> {
  const problem = scheduleShapeProblem(schedule);
  if (problem) throw new Error(problem);

  await meetDataWrites(meet, async () => {
    const scheduleKey = `${SCHEDULE_KEY_PREFIX}${meet}`;
    const next = JSON.stringify(schedule);
    const previous = await AsyncStorage.getItem(scheduleKey);
    if (previous !== next) {
      await AsyncStorage.setItem(scheduleKey, next);
      moveCalendarEvents(meet, previous, schedule);
    }

    try {
      await updateStore((store) => {
        const entry = store.meets[meet];
        store.meets[meet] = {
          schedule: null,
          scheduleKey,
          athletesKey: entry?.athletesKey || `${ATHLETES_KEY_PREFIX}${meet}`,
          athletes: [],
          liftingResultsKey: entry?.liftingResultsKey || `${LIFTING_RESULTS_KEY_PREFIX}${meet}`,
          lastSyncTime: Date.now(),
          athletesSyncedAt: entry?.athletesSyncedAt ?? 0,
          ...(entry?.athletesTag ? { athletesTag: entry.athletesTag } : {}),
        };
      });
    } catch (metadataError) {
      console.warn("Saved schedule payload but failed to update store metadata:", metadataError);
    }
  });
}

export const scheduleResource = createMutableResource<Schedule, [MeetName]>({
  getKey: (meet) => `schedule:${meet}`,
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

      await saveMeetSchedule(meet, data);
      return { data, lastUpdatedAt: Date.now() };
    },
  },
  isEqual: defaultIsEqual,
  isPublishable: (data) => data.length > 0,
  keepCached: (_cached, fresh) => fresh.length === 0,
  markVerified: (meet) => markMeetScheduleVerified(meet),
});

export function requireStored(result: ResourceRevalidation<Schedule>): void {
  if (result.stored === false) throw new Error("The schedule could not be stored");
}

export function primeScheduleFetch(meet: string): void {
  scheduleResource.revalidate(meet).catch((error: unknown) => {
    devLog("Launch schedule read failed; the Schedule tab asks again", { meet, error });
  });
}
