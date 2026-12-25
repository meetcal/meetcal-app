import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LiftResult, AthleteMeetResult } from '@/data/types/athletes';
import { devLog } from '@/lib/logger';
import { normalizeLiftResults } from '@/lib/athletes';
import { getStore, meetDataWrites, updateMeetEntry } from './offline-store-index';
import { athletesStorageKey, liftingResultsStorageKey, scheduleStorageKey } from './offline-storage-keys';
import { saveSessionAthleteCaches } from './session-roster-cache';
import { writeStoredLiftingResults } from './lifting-results-blob';
import { encodePersistedTag } from './persisted-tag';

export const UNCHANGED_SYNC_STAMP_INTERVAL_MS = 15 * 60 * 1000;

function listStoredSchedule(meetId: string, now: number): Promise<boolean> {
  return meetDataWrites(meetId, async () => {
    if ((await AsyncStorage.getItem(scheduleStorageKey(meetId))) === null) return false;
    return updateMeetEntry(meetId, (current) => (current ? null : { lastSyncTime: now }));
  });
}

export async function markMeetScheduleVerified(
  meetId: string,
  now: number = Date.now(),
  minIntervalMs: number = UNCHANGED_SYNC_STAMP_INTERVAL_MS,
): Promise<boolean> {
  const entry = (await getStore()).meets[meetId];
  if (!entry) return listStoredSchedule(meetId, now);
  const age = now - (entry.lastSyncTime);
  if (age >= 0 && age < minIntervalMs) return false;
  return updateMeetEntry(meetId, (current) =>
    current && now - current.lastSyncTime >= minIntervalMs ? { lastSyncTime: now } : null,
  );
}

export async function markMeetAthletesCurrent(meetId: string): Promise<void> {
  await meetDataWrites(meetId, () =>
    updateMeetEntry(meetId, (current) =>
      current ? { lastSyncTime: Date.now(), athletesSyncedAt: Date.now() } : null,
    ),
  );
}

export async function saveMeetAthletes(meetId: string, athletes: LiftResult[], tag: string | null = null): Promise<boolean> {
  return meetDataWrites(meetId, async () => {
    try {
      const athletesKey = athletesStorageKey(meetId);
      const existingPayload = await AsyncStorage.getItem(athletesKey);
      let existingAthletes: LiftResult[] = [];
      if (existingPayload) {
        try {
          const parsed: unknown = JSON.parse(existingPayload);
          existingAthletes = Array.isArray(parsed) ? normalizeLiftResults(parsed) : [];
        } catch (parseError) {
          console.warn('Ignoring invalid cached athlete payload:', parseError);
        }
      }
      if (athletes.length === 0 && existingAthletes.length > 0) {
        devLog('Roster answered with no athletes; keeping the stored roster', { meetId });
        return false;
      }
      const payload = JSON.stringify(athletes);
      const payloadUnchanged = payload === existingPayload;
      if (!payloadUnchanged) {
        await AsyncStorage.setItem(athletesKey, payload);
        await saveSessionAthleteCaches(meetId, athletes);
      }

      try {
        await updateMeetEntry(meetId, () => ({
          lastSyncTime: Date.now(),
          athletesSyncedAt: Date.now(),
          athletesTag: encodePersistedTag(tag) ?? undefined,
        }));
      } catch (metadataError) {
        console.warn('Saved athletes payload but failed to update store metadata:', metadataError);
      }
      return true;
    } catch (error) {
      console.error('Error saving meet athletes:', error);
      throw error;
    }
  });
}

export async function saveMeetLiftingResults(meetId: string, liftingResults: AthleteMeetResult[]): Promise<void> {
  return meetDataWrites(meetId, async () => {
    try {
      const liftingResultsKey = liftingResultsStorageKey(meetId);

      if (liftingResults.length === 0) {
        const existing = await AsyncStorage.getItem(liftingResultsKey);
        if (existing) {
          return;
        }
      }

      await writeStoredLiftingResults(liftingResultsKey, liftingResults);
    
      try {
        await updateMeetEntry(meetId, () => ({ lastSyncTime: Date.now() }));
      } catch (metadataError) {
        console.warn('Saved lifting results payload but failed to update store metadata:', metadataError);
      }
    } catch (error) {
      console.error('Error saving meet lifting results:', error);
      throw error;
    }
  });
}
