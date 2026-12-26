import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { MeetName } from '@/data/types/meet';
import { isAccountDeleted } from '@/lib/deleted-accounts';
import { logged, removeStored, storage, storedText, StorageFailed } from '@/lib/device-storage';
import { bugsAsFailures, caught, type Caught } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';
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

export const storedSessions = Effect.fnUntraced(function* (store: SavedSessionsStore, userId: string | null, forceStorageRead = false) {
  if (!userId) return [];
  const { cache } = store;
  if (isAccountDeleted(userId)) {
    if (cache.owner === userId) clearSavedSessionsCache(cache);
    return [];
  }
  const sameOwner = cache.owner === userId;
  if (!forceStorageRead && sameOwner && cache.raw !== null) return cache.sessions;

  const raw = yield* storedText(getSavedSessionsKey(userId));
  if (sameOwner && raw && raw === cache.raw) return cache.sessions;

  const parsedSessions = parseStoredSessions(raw).filter((session) => session.meet);
  if (store.isActive(userId)) {
    cache.owner = userId;
    cache.raw = raw;
    cache.sessions = parsedSessions;
  }
  return parsedSessions;
});

export class UnconfirmedSessionWrite extends Error {}

export class SessionWriteUnconfirmed extends Data.TaggedError('SessionWriteUnconfirmed')<Caught> {}

const MAX_WRITE_CONFIRMATION_READS = 3;

const confirmedWrite = Effect.fnUntraced(function* (key: string, value: string) {
  const failure = yield* storage(() => AsyncStorage.setItem(key, value)).pipe(
    Effect.as(undefined),
    Effect.catch((failed) => Effect.succeed(failed)),
  );
  const mismatches: (string | null)[] = [];
  for (let attempt = 0; attempt < MAX_WRITE_CONFIRMATION_READS; attempt += 1) {
    const stored = yield* storedText(key).pipe(Effect.catch(() => Effect.succeed(undefined)));
    if (stored === value) return;
    if (stored !== undefined) mismatches.push(stored);
  }
  if (mismatches.length === MAX_WRITE_CONFIRMATION_READS && new Set(mismatches).size === 1) {
    return yield* failure ?? new StorageFailed(caught(new Error('Saved sessions: write did not persist')));
  }
  return yield* new SessionWriteUnconfirmed(
    caught(new UnconfirmedSessionWrite('Saved sessions: write could not be confirmed', { cause: failure?.cause })),
  );
});

export const sessionDataWritten = Effect.fnUntraced(function* (userId: string, key: string, value: string) {
  if (isAccountDeleted(userId)) return;
  const written = yield* Effect.result(confirmedWrite(key, value));
  if (isAccountDeleted(userId)) yield* removeStored(key);
  yield* Effect.fromResult(written);
});

export const sessionsCommitted = Effect.fnUntraced(function* (
  store: SavedSessionsStore,
  userId: string | null,
  nextSessions: SavedSession[],
) {
  if (!userId || !store.isActive(userId) || isAccountDeleted(userId)) return;
  const { cache } = store;
  const serialized = JSON.stringify(nextSessions);
  const unchanged = cache.owner === userId && cache.raw === serialized;
  if (!unchanged) {
    yield* sessionDataWritten(userId, getSavedSessionsKey(userId), serialized);
    if (!store.isActive(userId)) return;
    cache.raw = serialized;
    cache.sessions = nextSessions;
  }
  cache.owner = userId;
  store.publish(cache.sessions);
});

export const storedSessionsRemoved = Effect.fnUntraced(function* (store: SavedSessionsStore, userId: string) {
  const key = getSavedSessionsKey(userId);
  yield* removeStored(key);
  if (!store.isActive(userId)) return;
  if ((yield* storedText(key)) !== null) {
    return yield* new StorageFailed(caught(new Error('Saved sessions: removal did not persist')));
  }
  if (!store.isActive(userId)) return;
  const { cache } = store;
  cache.owner = userId;
  cache.raw = null;
  cache.sessions = [];
  store.publish([]);
});

export const storedSessionsShown = <E>(store: SavedSessionsStore, userId: string, read: Effect.Effect<SavedSession[], E>) =>
  read.pipe(
    Effect.map((saved) => {
      if (store.isActive(userId)) store.publish(saved);
    }),
    bugsAsFailures,
    Effect.catch(logged('Error loading saved sessions from AsyncStorage fallback:')),
  );
