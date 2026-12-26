import { parseStoredSessions, type SavedSession } from '@/lib/saved-sessions-codec';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { isAccountDeleted } from '@/lib/deleted-accounts';
import { withSessionStorage } from '@/lib/saved-sessions-storage';
import { getSavedSessionsKey } from '@/utils/session';

export type { SavedSession } from '@/lib/saved-sessions-codec';
export { normalizeStoredSession, parseStoredSessions } from '@/lib/saved-sessions-codec';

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
