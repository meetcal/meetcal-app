import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Schedule } from '@/types/schedule';
import type { LiftResult, AthleteMeetResult } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import { isSchedule, scheduleShapeProblem } from '@/lib/schedule-shape';
import { normalizeLiftResults } from '@/lib/athletes';
import { getStore } from './offline-store-index';
import { athletesStorageKey, liftingResultsStorageKey, scheduleStorageKey } from './offline-storage-keys';
import { readStoredLiftingResults } from './lifting-results-blob';

export interface MeetData {
  schedule: Schedule | null;
  athletes: LiftResult[];
  lastSyncTime: number;
  athletesSyncedAt: number;
}

export async function readStoredAthletes(meetId: string): Promise<LiftResult[]> {
  try {
    const athletesString = await AsyncStorage.getItem(athletesStorageKey(meetId));
    if (!athletesString) return [];
    const parsed: unknown = JSON.parse(athletesString);
    return Array.isArray(parsed) ? normalizeLiftResults(parsed) : [];
  } catch (error) {
    console.error('Error reading stored athletes:', error);
    return [];
  }
}

async function readCachedSchedule(meetId: string): Promise<Schedule | null> {
  const scheduleString = await AsyncStorage.getItem(scheduleStorageKey(meetId));
  if (!scheduleString) return null;
  try {
    const parsed: unknown = JSON.parse(scheduleString);
    if (isSchedule(parsed)) return parsed;
    console.warn('Ignoring cached schedule:', scheduleShapeProblem(parsed));
    return null;
  } catch (parseError) {
    console.warn('Ignoring invalid cached schedule payload:', parseError);
    return null;
  }
}

export async function getMeetData(meetId: MeetName): Promise<MeetData> {
  try {
    const [store, schedule, athletes] = await Promise.all([
      getStore(),
      readCachedSchedule(meetId),
      readStoredAthletes(meetId),
    ]);
    const entry = store.meets[meetId];
    return {
      schedule,
      athletes,
      lastSyncTime: entry?.lastSyncTime ?? 0,
      athletesSyncedAt: entry?.athletesSyncedAt ?? 0,
    };
  } catch (error) {
    console.error('Error getting meet data:', error);
    throw error;
  }
}

export async function getMeetLiftingResults(meetId: MeetName): Promise<AthleteMeetResult[]> {
  try {
    return await readStoredLiftingResults(liftingResultsStorageKey(meetId));
  } catch (error) {
    console.error('Error getting meet lifting results:', error);
    return [];
  }
}

export async function getMeetSchedule(meetId: string): Promise<Schedule> {
  try {
    return (await readCachedSchedule(meetId)) ?? [];
  } catch (error) {
    console.error('Error getting meet schedule:', error);
    return [];
  }
}
