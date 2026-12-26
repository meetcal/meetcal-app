import { isRecord } from '@/lib/is-record';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MeetName } from '@/data/types/meet';
import { isAccountDeleted } from '@/lib/deleted-accounts';
import { withSessionStorage } from '@/lib/saved-sessions-storage';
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
  const raw = await withSessionStorage(userId, () => AsyncStorage.getItem(getSavedSessionsKey(userId)));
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

export function publishStoredSessions(store: SavedSessionsStore, userId: string, sessions: SavedSession[]): void {
  if (!store.isActive(userId) || isAccountDeleted(userId)) return;
  store.cache.owner = userId;
  store.cache.raw = JSON.stringify(sessions);
  store.cache.sessions = sessions;
  store.publish(sessions);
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
    await withSessionStorage(userId, () => AsyncStorage.setItem(getSavedSessionsKey(userId), serialized));
    if (isAccountDeleted(userId)) {
      await AsyncStorage.removeItem(getSavedSessionsKey(userId));
      return;
    }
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
  await withSessionStorage(userId, () => AsyncStorage.removeItem(getSavedSessionsKey(userId)));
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
): Promise<void> {
  try {
    const saved = await readStoredSessions(store, userId, true);
    if (store.isActive(userId)) store.publish(saved);
  } catch (localError) {
    console.error('Error loading saved sessions from AsyncStorage fallback:', localError);
    if (store.isActive(userId)) store.publish(store.cache.owner === userId ? store.cache.sessions : []);
  }
}
