import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';

import type { LiftResult, AthleteMeetResult } from '@/data/types/athletes';
import { devLog } from '@/lib/logger';
import { logged, loggedAs, storage, storedText } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { inMeetTurn, meetEntryUpdated, offlineStore, type MeetIndexEntry } from './offline-store-index';
import { athletesStorageKey, liftingResultsStorageKey, scheduleStorageKey } from './offline-storage-keys';
import { sessionAthletesStored } from './session-roster-cache';
import { athletesFromPayload } from './meet-data-reads';
import { liftingResultsStored } from './lifting-results-blob';
import { captureClearEpoch, wasClearedSince, type ClearEpoch } from './offline-clears';
import { isOfflineCopy } from './meet-package-health';
import { encodePersistedTag } from './persisted-tag';

export const UNCHANGED_SYNC_STAMP_INTERVAL_MS = 15 * 60 * 1000;

const storedScheduleListed = Effect.fnUntraced(function* (meetId: string, now: number) {
  if ((yield* storedText(scheduleStorageKey(meetId))) === null) return false;
  return yield* meetEntryUpdated(meetId, (current) => (current ? null : { lastSyncTime: now }));
});

const scheduleVerified = Effect.fnUntraced(function* (meetId: string, now: number, minIntervalMs: number) {
  if (yield* isOfflineCopy(meetId)) return false;
  const entry = (yield* offlineStore).meets[meetId];
  if (!entry) return yield* inMeetTurn(meetId, storedScheduleListed(meetId, now));
  const age = now - entry.lastSyncTime;
  if (age >= 0 && age < minIntervalMs) return false;
  return yield* meetEntryUpdated(meetId, (current) =>
    current && now - current.lastSyncTime >= minIntervalMs ? { lastSyncTime: now } : null,
  );
});

export function markMeetScheduleVerified(
  meetId: string,
  now: number = Date.now(),
  minIntervalMs: number = UNCHANGED_SYNC_STAMP_INTERVAL_MS,
): Promise<boolean> {
  return promised(scheduleVerified(meetId, now, minIntervalMs));
}

export const storedRosterCurrent = (meetId: string) =>
  inMeetTurn(
    meetId,
    meetEntryUpdated(meetId, (current) => (current ? { lastSyncTime: Date.now(), athletesSyncedAt: Date.now() } : null)).pipe(Effect.asVoid),
  );

export const meetSaveRecorded = (meetId: string, saved: string, entry: () => Partial<MeetIndexEntry>) =>
  meetEntryUpdated(meetId, entry).pipe(
    Effect.catch(logged(`Saved ${saved} payload but failed to update store metadata:`, 'warn')),
  );

const athletesChanged = Effect.fnUntraced(function* (
  meetId: string,
  athletes: LiftResult[],
  tag: string | null,
  requestedAt: ClearEpoch,
) {
  if (wasClearedSince(meetId, requestedAt) || (yield* isOfflineCopy(meetId))) return false;
  const athletesKey = athletesStorageKey(meetId);
  const existingPayload = yield* storedText(athletesKey);
  const existingAthletes = existingPayload
    ? yield* athletesFromPayload(existingPayload).pipe(
        Effect.catch(loggedAs<LiftResult[]>([], 'Ignoring invalid cached athlete payload:', 'warn')),
      )
    : [];
  if (athletes.length === 0 && existingAthletes.length > 0) {
    devLog('Roster answered with no athletes; keeping the stored roster', { meetId });
    return false;
  }
  const payload = JSON.stringify(athletes);
  if (payload !== existingPayload) {
    yield* storage(() => AsyncStorage.setItem(athletesKey, payload));
    yield* sessionAthletesStored(meetId, athletes);
  }
  yield* meetSaveRecorded(meetId, 'athletes', () => ({
    lastSyncTime: Date.now(),
    athletesSyncedAt: Date.now(),
    athletesTag: encodePersistedTag(tag) ?? undefined,
    packageSyncedAt: undefined,
  }));
  return true;
});

export const meetAthletesSaved = (meetId: string, athletes: LiftResult[], tag: string | null = null) => {
  const requestedAt = captureClearEpoch();
  return inMeetTurn(
    meetId,
    athletesChanged(meetId, athletes, tag, requestedAt).pipe(Effect.tapError(logged('Error saving meet athletes:'))),
  );
};

const liftingResultsChanged = Effect.fnUntraced(function* (meetId: string, results: AthleteMeetResult[]) {
  const key = liftingResultsStorageKey(meetId);
  if (results.length === 0 && (yield* storedText(key))) return;
  yield* liftingResultsStored([{ key, results }]);
  yield* meetSaveRecorded(meetId, 'lifting results', () => ({ lastSyncTime: Date.now() }));
});

export const meetLiftingResultsSaved = (meetId: string, liftingResults: AthleteMeetResult[]) =>
  inMeetTurn(
    meetId,
    liftingResultsChanged(meetId, liftingResults).pipe(Effect.tapError(logged('Error saving meet lifting results:'))),
  );
