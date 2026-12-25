import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LiftResult, AthleteMeetResult } from '@/data/types/athletes';
import { devLog } from '@/lib/logger';
import { normalizeLiftResults } from '@/lib/athletes';
import { emptyMeetEntry, getStore, meetDataWrites, updateStore } from './offline-store-index';
import { ATHLETES_KEY_PREFIX, LIFTING_RESULTS_KEY_PREFIX } from './offline-storage-keys';
import { saveSessionAthleteCaches } from './session-roster-cache';
import { writeStoredLiftingResults } from './lifting-results-blob';
import { encodePersistedTag } from './persisted-tag';

export const UNCHANGED_SYNC_STAMP_INTERVAL_MS = 15 * 60 * 1000;

export async function markMeetScheduleVerified(
  meetId: string,
  now: number = Date.now(),
  minIntervalMs: number = UNCHANGED_SYNC_STAMP_INTERVAL_MS,
): Promise<boolean> {
  const entry = (await getStore()).meets[meetId];
  if (!entry?.scheduleKey) return false;
  const age = now - (entry.lastSyncTime ?? 0);
  if (age >= 0 && age < minIntervalMs) return false;
  let wrote = false;
  await updateStore((store) => {
    const current = store.meets[meetId];
    if (!current?.scheduleKey) return;
    const currentAge = now - (current.lastSyncTime ?? 0);
    if (currentAge < minIntervalMs) return;
    current.lastSyncTime = now;
    wrote = true;
  });
  return wrote;
}

export async function markMeetAthletesCurrent(meetId: string): Promise<void> {
  await meetDataWrites(meetId, () =>
    updateStore((store) => {
      const entry = store.meets[meetId];
      if (!entry) return;
      entry.lastSyncTime = Date.now();
      entry.athletesSyncedAt = Date.now();
    }),
  );
}

export async function saveMeetAthletes(meetId: string, athletes: LiftResult[], tag: string | null = null): Promise<boolean> {
  return meetDataWrites(meetId, async () => {
    try {
      const athletesKey = `${ATHLETES_KEY_PREFIX}${meetId}`;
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
        await updateStore((store) => {
          if (!store.meets[meetId]) {
            store.meets[meetId] = { ...emptyMeetEntry(meetId), lastSyncTime: Date.now() };
          }
          store.meets[meetId].athletesKey = athletesKey;
          store.meets[meetId].athletes = [];
          store.meets[meetId].lastSyncTime = Date.now();
          store.meets[meetId].athletesSyncedAt = Date.now();
          const storedTag = encodePersistedTag(tag);
          if (storedTag) store.meets[meetId].athletesTag = storedTag;
          else delete store.meets[meetId].athletesTag;
        });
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
      const liftingResultsKey = `${LIFTING_RESULTS_KEY_PREFIX}${meetId}`;

      if (liftingResults.length === 0) {
        const existing = await AsyncStorage.getItem(liftingResultsKey);
        if (existing) {
          return;
        }
      }

      await writeStoredLiftingResults(liftingResultsKey, liftingResults);
    
      try {
        await updateStore((store) => {
          if (!store.meets[meetId]) {
            store.meets[meetId] = { ...emptyMeetEntry(meetId), lastSyncTime: Date.now() };
          } else {
            store.meets[meetId].liftingResultsKey = liftingResultsKey;
            store.meets[meetId].lastSyncTime = Date.now();
          }
        });
      } catch (metadataError) {
        console.warn('Saved lifting results payload but failed to update store metadata:', metadataError);
      }
    } catch (error) {
      console.error('Error saving meet lifting results:', error);
      throw error;
    }
  });
}
