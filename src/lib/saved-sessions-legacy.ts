import { isRecord } from '@/lib/is-record';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { MeetName } from '@/data/types/meet';
import { normalizeStoredSession, type SavedSession } from '@/lib/saved-sessions-store';
import { migrateSessionsToMeetSpecific } from '@/utils/migration';
import { getAllSavedSessionsKeys, getSavedSessionsKey } from '@/utils/session';

export function getLegacySavedSessionsKeys(userId: string): string[] {
  const primary = getSavedSessionsKey(userId);
  return getAllSavedSessionsKeys(userId).filter((key) => key !== primary);
}

function parseRows(raw: string | null): unknown[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function rowNeedsMeet(row: unknown): boolean {
  if (!isRecord(row)) return true;
  const meet = row.meet;
  return typeof meet !== 'string' || meet.length === 0;
}

function rowMeet(row: unknown): string | null {
  if (!isRecord(row)) return null;
  const meet = row.meet;
  return typeof meet === 'string' ? meet : null;
}

export interface LegacyMigrationBatch {
  key: string;
  sessions: SavedSession[];
}

export async function findLegacySessionsNeedingMigration(
  userId: string,
  currentMeet: MeetName,
): Promise<LegacyMigrationBatch[]> {
  const batches: LegacyMigrationBatch[] = [];
  for (const key of getAllSavedSessionsKeys(userId)) {
    let rows: unknown[];
    try {
      rows = parseRows(await AsyncStorage.getItem(key));
    } catch (error) {
      console.error(`Saved sessions: could not read legacy key ${key}`, error);
      continue;
    }
    if (rows.length === 0 || !rows.some(rowNeedsMeet)) continue;
    const toMigrate = key === getSavedSessionsKey(userId) ? rows.filter(rowNeedsMeet) : rows;
    const sessions = migrateSessionsToMeetSpecific(toMigrate, currentMeet).filter(
      (session) =>
        typeof session.sessionNumber === 'number' &&
        typeof session.platform === 'string' &&
        normalizeStoredSession(session) !== null,
    );
    if (sessions.length > 0) batches.push({ key, sessions });
  }
  return batches;
}

export async function removeLegacySavedSessionsKey(userId: string, key: string): Promise<void> {
  if (key === getSavedSessionsKey(userId)) return;
  await AsyncStorage.removeItem(key);
}

export async function resetLegacySavedSessions(
  userId: string,
  meet: MeetName | null,
): Promise<void> {
  for (const key of getLegacySavedSessionsKeys(userId)) {
    try {
      if (meet === null) {
        await AsyncStorage.removeItem(key);
        continue;
      }
      const raw = await AsyncStorage.getItem(key);
      if (!raw) continue;
      const rows = parseRows(raw);
      const kept = rows.filter((row) => rowMeet(row) !== meet);
      if (kept.length === rows.length) continue;
      if (kept.length === 0) {
        await AsyncStorage.removeItem(key);
      } else {
        await AsyncStorage.setItem(key, JSON.stringify(kept));
      }
    } catch (error) {
      console.error(`Saved sessions: could not reset legacy key ${key}`, error);
    }
  }
}
