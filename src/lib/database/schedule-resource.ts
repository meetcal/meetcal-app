import type { MeetName } from "@/data/types/meet";
import { createMutableResource, defaultIsEqual } from "@/lib/data/mutable-resource";
import { getMeetSchedule } from "@/lib/database/meet-data-reads";
import { getMeetWriteGeneration } from "@/lib/database/offline-store-index";
import { saveMeetSchedule } from "@/lib/database/meet-data-saves";
import { fetchSchedule } from "@/lib/database/queries";
import { devLog } from "@/lib/logger";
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
  fetchFresh: (meet) => fetchSchedule(meet),
  persistFresh: async (data, meet) => {
    if (data.length === 0) {
      return null;
    }

    await saveMeetSchedule(meet, data);
    refreshCalendarEvents(meet, data).catch((error: unknown) => {
      console.warn("Calendar: could not move events to the new schedule", error);
    });
    return { data, lastUpdatedAt: Date.now() };
  },
  isEqual: defaultIsEqual,
  isPublishable: (data) => data.length > 0,
});

export function primeScheduleFetch(meet: string): void {
  scheduleResource.revalidate(meet).catch((error: unknown) => {
    devLog("Launch schedule read failed; the Schedule tab asks again", { meet, error });
  });
}
