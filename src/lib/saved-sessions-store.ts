import { isRecord } from '@/lib/is-record';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MeetName } from '@/data/types/meet';
import { isAccountDeleted } from '@/lib/deleted-accounts';
import { getSavedSessionsKey } from '@/utils/session';

export interface SavedSession {
  id: string;
  meet: MeetName;
  sessionNumber: number;
  platform: string;
  weightClass: string;
  startTime: string;
  weighInTime: string;
  date: string;
  notes?: string;
  athleteNames?: string[];
  athleteName?: string;
}

export type LocalEdit = { at: number } & ({ ids: string[] } | { reset: string | null });

export function parseLocalEdit(value: unknown): LocalEdit | undefined {
  if (!isRecord(value) || typeof value.at !== 'number' || !Number.isFinite(value.at)) return;
  if (Array.isArray(value.ids) && value.ids.every((id): id is string => typeof id === 'string')) {
    return { at: value.at, ids: value.ids };
  }
  if (value.reset === null || typeof value.reset === 'string') return { at: value.at, reset: value.reset };
}

export function normalizeStoredSession(value: unknown): SavedSession | null {
  if (!isRecord(value)) return null;
  const row = value;
  const text = (field: unknown): string => (typeof field === 'string' ? field : '');

  const sessionNumber =
    typeof row.sessionNumber === 'number'
      ? row.sessionNumber
      : typeof row.sessionNumber === 'string' && row.sessionNumber.trim() !== ''
        ? Number(row.sessionNumber)
        : NaN;
  if (
    typeof row.id !== 'string' || row.id.trim().length === 0 ||
    typeof row.meet !== 'string' || row.meet.trim().length === 0 ||
    !Number.isInteger(sessionNumber) || sessionNumber < 1 ||
    typeof row.platform !== 'string' || row.platform.trim().length === 0
  ) {
    return null;
  }

  const session: SavedSession = {
    id: row.id,
    meet: row.meet,
    sessionNumber,
    platform: row.platform,
    weightClass: text(row.weightClass),
    startTime: text(row.startTime),
    weighInTime: text(row.weighInTime),
    date: text(row.date),
  };
  if (typeof row.notes === 'string') session.notes = row.notes;
  if (typeof row.athleteName === 'string') session.athleteName = row.athleteName;
  if (Array.isArray(row.athleteNames)) {
    session.athleteNames = row.athleteNames.filter(
      (name: unknown): name is string => typeof name === 'string',
    );
  }
  return session;
}

export function parseStoredSessions(raw: string | null): SavedSession[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const sessions: SavedSession[] = [];
    const seen = new Set<string>();
    for (const value of parsed) {
      const session = normalizeStoredSession(value);
      if (!session || seen.has(session.id)) continue;
      seen.add(session.id);
      sessions.push(session);
    }
    return sessions;
  } catch {
    return [];
  }
}

export interface SavedSessionsCache {
  owner: string | null;
  raw: string | null;
  sessions: SavedSession[];
}

export function createSavedSessionsCache(): SavedSessionsCache {
  return { owner: null, raw: null, sessions: [] };
}

export function clearSavedSessionsCache(cache: SavedSessionsCache): void {
  cache.raw = null;
  cache.sessions = [];
  cache.owner = null;
}

export interface SavedSessionsStore {
  cache: SavedSessionsCache;
  isActive: (userId: string) => boolean;
  publish: (sessions: SavedSession[]) => void;
}

export async function readStoredSessions(
  store: SavedSessionsStore,
  userId: string | null,
  forceStorageRead = false,
): Promise<SavedSession[]> {
  if (!userId) return [];
  const { cache } = store;
  if (isAccountDeleted(userId)) {
    if (cache.owner === userId) clearSavedSessionsCache(cache);
    return [];
  }
  const sameOwner = cache.owner === userId;
  if (!forceStorageRead && sameOwner && cache.raw !== null) {
    return cache.sessions;
  }
  const raw = await AsyncStorage.getItem(getSavedSessionsKey(userId));
  if (sameOwner && raw && raw === cache.raw) {
    return cache.sessions;
  }

  const parsedSessions = parseStoredSessions(raw).filter((session) => session.meet);
  if (store.isActive(userId)) {
    cache.owner = userId;
    cache.raw = raw;
    cache.sessions = parsedSessions;
  }
  return parsedSessions;
}

export class UnconfirmedSessionWrite extends Error {}

const MAX_WRITE_CONFIRMATION_READS = 3;

export async function writeSessionData(userId: string, key: string, value: string): Promise<void> {
  if (isAccountDeleted(userId)) return;
  let failure: unknown;
  try {
    await AsyncStorage.setItem(key, value);
  } catch (error) {
    failure = error;
  }
  try {
    const mismatches: (string | null)[] = [];
    for (let attempt = 0; attempt < MAX_WRITE_CONFIRMATION_READS; attempt += 1) {
      const stored = await AsyncStorage.getItem(key).catch(() => undefined);
      if (stored === value) return;
      if (stored !== undefined) mismatches.push(stored);
    }
    if (mismatches.length === MAX_WRITE_CONFIRMATION_READS && new Set(mismatches).size === 1) {
      throw failure ?? new Error('Saved sessions: write did not persist');
    }
    throw new UnconfirmedSessionWrite('Saved sessions: write could not be confirmed', { cause: failure });
  } finally {
    if (isAccountDeleted(userId)) await AsyncStorage.removeItem(key);
  }
}

export async function commitStoredSessions(
  store: SavedSessionsStore,
  userId: string | null,
  nextSessions: SavedSession[],
): Promise<void> {
  if (!userId || !store.isActive(userId) || isAccountDeleted(userId)) return;
  const { cache } = store;
  const serialized = JSON.stringify(nextSessions);
  const unchanged = cache.owner === userId && cache.raw === serialized;
  if (!unchanged) {
    await writeSessionData(userId, getSavedSessionsKey(userId), serialized);
    if (!store.isActive(userId)) return;
    cache.raw = serialized;
    cache.sessions = nextSessions;
  }
  cache.owner = userId;
  store.publish(cache.sessions);
}

export async function removeStoredSessions(
  store: SavedSessionsStore,
  userId: string,
): Promise<void> {
  await AsyncStorage.removeItem(getSavedSessionsKey(userId));
  if (!store.isActive(userId)) return;
  if (await AsyncStorage.getItem(getSavedSessionsKey(userId)) !== null) {
    throw new Error('Saved sessions: removal did not persist');
  }
  if (!store.isActive(userId)) return;
  const { cache } = store;
  cache.owner = userId;
  cache.raw = null;
  cache.sessions = [];
  store.publish([]);
}

export async function reloadStoredSessionsFallback(
  store: SavedSessionsStore,
  userId: string,
  read: () => Promise<SavedSession[]>,
): Promise<void> {
  try {
    const saved = await read();
    if (store.isActive(userId)) store.publish(saved);
  } catch (localError) {
    console.error('Error loading saved sessions from AsyncStorage fallback:', localError);
  }
}
