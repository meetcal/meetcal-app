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

export interface MeetData {
  schedule: Schedule | null;
  athletes: LiftResult[];
  lastSyncTime: number;
  athletesSyncedAt: number;
}

export const athletesFromPayload = (payload: string) =>
  decoding(() => {
    const parsed: unknown = JSON.parse(payload);
    return Array.isArray(parsed) ? normalizeLiftResults(parsed) : [];
  });

const storedAthletes = Effect.fnUntraced(
  function* (meetId: string) {
    const payload = yield* storedText(athletesStorageKey(meetId));
    return payload ? yield* athletesFromPayload(payload) : [];
  },
  (work) => work.pipe(Effect.catch(loggedAs<LiftResult[]>([], 'Error reading stored athletes:'))),
);

export function readStoredAthletes(meetId: string): Promise<LiftResult[]> {
  return promised(storedAthletes(meetId));
}

function parseSchedule(payload: string): Schedule | null {
  const parsed: unknown = JSON.parse(payload);
  if (isSchedule(parsed)) return parsed;
  console.warn('Ignoring cached schedule:', scheduleShapeProblem(parsed));
  return null;
}

const storedSchedule = Effect.fnUntraced(function* (meetId: string) {
  const payload = yield* storedText(scheduleStorageKey(meetId));
  if (!payload) return null;
  return yield* decoding(() => parseSchedule(payload)).pipe(
    Effect.catch(loggedAs(null, 'Ignoring invalid cached schedule payload:', 'warn')),
  );
});

export const storedMeetData = Effect.fnUntraced(
  function* (meetId: MeetName) {
    const [store, schedule, athletes] = yield* Effect.all([offlineStore, storedSchedule(meetId), storedAthletes(meetId)], {
      concurrency: 'unbounded',
    });
    const entry = store.meets[meetId];
    return {
      schedule,
      athletes,
      lastSyncTime: entry?.lastSyncTime ?? 0,
      athletesSyncedAt: entry?.athletesSyncedAt ?? 0,
    };
  },
  (work) => work.pipe(Effect.tapError(logged('Error getting meet data:'))),
);

export function getMeetData(meetId: MeetName): Promise<MeetData> {
  return promised(storedMeetData(meetId));
}

export function getMeetLiftingResults(meetId: MeetName): Promise<AthleteMeetResult[]> {
  return promised(
    storedLiftingResults(liftingResultsStorageKey(meetId)).pipe(
      Effect.catch(loggedAs<AthleteMeetResult[]>([], 'Error getting meet lifting results:')),
    ),
  );
}

export function getMeetSchedule(meetId: string): Promise<Schedule> {
  return promised(
    storedSchedule(meetId).pipe(
      Effect.map((schedule) => schedule ?? []),
      Effect.catch(loggedAs<Schedule>([], 'Error getting meet schedule:')),
    ),
  );
}
