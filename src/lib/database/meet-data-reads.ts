import * as Effect from 'effect/Effect';

import type { Schedule } from '@/types/schedule';
import type { LiftResult, AthleteMeetResult } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import { isSchedule, scheduleShapeProblem } from '@/lib/schedule-shape';
import { normalizeLiftResults } from '@/lib/athletes';
import { decoding, logged, loggedAs, storedText } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { offlineStore } from './offline-store-index';
import { athletesStorageKey, liftingResultsStorageKey, scheduleStorageKey } from './offline-storage-keys';
import { storedLiftingResults } from './lifting-results-blob';
import { storedPackage, usablePackage } from './meet-package-store';

export interface MeetData {
  schedule: Schedule | null;
  athletes: LiftResult[];
  hasPackage: boolean;
  lastSyncTime: number;
  athletesSyncedAt: number;
}

export const athletesFromPayload = (payload: string) =>
  decoding(() => {
    const parsed: unknown = JSON.parse(payload);
    return Array.isArray(parsed) ? normalizeLiftResults(parsed) : [];
  });

const storedRoster = <E>(meetId: string, read: (payload: string) => Effect.Effect<LiftResult[], E>) =>
  storedText(athletesStorageKey(meetId)).pipe(Effect.flatMap((payload) => (payload ? read(payload) : Effect.succeed<LiftResult[]>([]))));

const browsedAthletes = (meetId: string) =>
  storedRoster(meetId, (payload) =>
    athletesFromPayload(payload).pipe(Effect.catch(loggedAs<LiftResult[]>([], 'Error reading stored athletes:'))),
  );

export const storedAthletes = (meetId: string) =>
  usablePackage(meetId).pipe(Effect.flatMap((pkg) => (pkg ? Effect.succeed(pkg.athletes) : browsedAthletes(meetId))));

export function completeRoster(payload: string): LiftResult[] | null {
  const parsed: unknown = JSON.parse(payload);
  if (!Array.isArray(parsed)) return null;
  const athletes = normalizeLiftResults(parsed);
  return athletes.length === parsed.length ? athletes : null;
}

export const readableAthletes = Effect.fnUntraced(function* (meetId: string) {
  const pkg = yield* storedPackage(meetId);
  if (pkg) return pkg.athletes;
  return yield* storedRoster(meetId, (payload) =>
    decoding(() => {
      const athletes = completeRoster(payload);
      if (!athletes) throw new Error(`The stored roster of ${meetId} has rows that cannot be read`);
      return athletes;
    }),
  );
});

function parseSchedule(payload: string): Schedule | null {
  const parsed: unknown = JSON.parse(payload);
  if (isSchedule(parsed)) return parsed;
  console.warn('Ignoring cached schedule:', scheduleShapeProblem(parsed));
  return null;
}

const browsedSchedule = Effect.fnUntraced(function* (meetId: string) {
  const payload = yield* storedText(scheduleStorageKey(meetId));
  if (!payload) return null;
  return yield* decoding(() => parseSchedule(payload)).pipe(
    Effect.catch(loggedAs(null, 'Ignoring invalid cached schedule payload:', 'warn')),
  );
});

export const storedSchedule = (meetId: string) =>
  usablePackage(meetId).pipe(Effect.flatMap((pkg) => (pkg ? Effect.succeed(pkg.schedule) : browsedSchedule(meetId))));

export const storedMeetData = Effect.fnUntraced(
  function* (meetId: MeetName) {
    const [store, pkg] = yield* Effect.all([offlineStore, usablePackage(meetId)], { concurrency: 'unbounded' });
    const entry = store.meets[meetId];
    const lostItsPackage = pkg === null && entry?.packageSyncedAt !== undefined;
    const [schedule, athletes] = pkg
      ? [pkg.schedule, pkg.athletes]
      : yield* Effect.all([browsedSchedule(meetId), browsedAthletes(meetId)], { concurrency: 'unbounded' });
    return {
      hasPackage: pkg !== null,
      schedule,
      athletes,
      lastSyncTime: lostItsPackage ? 0 : (entry?.packageSyncedAt ?? entry?.lastSyncTime ?? 0),
      athletesSyncedAt: lostItsPackage ? 0 : (entry?.athletesSyncedAt ?? 0),
    };
  },
  (work) => work.pipe(Effect.tapError(logged('Error getting meet data:'))),
);

export async function getLastSyncTime(meetId: MeetName): Promise<number | null> {
  return (await promised(storedMeetData(meetId))).lastSyncTime || null;
}

export const storedMeetResults = (meetId: MeetName) =>
  storedLiftingResults(liftingResultsStorageKey(meetId)).pipe(
    Effect.catch(loggedAs<AthleteMeetResult[]>([], 'Error getting meet lifting results:')),
  );

export const storedScheduleOrEmpty = (meetId: string) =>
  storedSchedule(meetId).pipe(
    Effect.map((schedule) => schedule ?? []),
    Effect.catch(loggedAs<Schedule>([], 'Error getting meet schedule:')),
  );

export function getMeetSchedule(meetId: string): Promise<Schedule> {
  return promised(storedScheduleOrEmpty(meetId));
}
