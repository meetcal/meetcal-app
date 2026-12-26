import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { createKeyedWriteChain, inTurn } from '@/lib/data/write-chain';
import { logged, loggedAs, removeStored, storedText, storeJson, tallied, totalTally, type ClearTally } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';
import { decodePersistedTag, encodePersistedTag } from '@/lib/database/persisted-tag';
import type { ReadCached } from './cached-shapes';

export type OfflineCacheEntry<T> = {
  data: T;
  lastSynced: number;
  tag?: string | null;
};

type StoredOfflineCacheEntry = {
  data: unknown;
  lastSynced: number;
  tag?: string;
};

export const OFFLINE_CACHE_KEYS = {
  standards: '@offline_cache/standards',
  qualifyingTotals: '@offline_cache/qualifying_totals',
  qualifyingTotalsBrowse: '@offline_cache/qualifying_totals_browse',
  qualifyingTotalCategories: '@offline_cache/qualifying_total_categories',
  intlRankings: '@offline_cache/intl_rankings',
  records: '@offline_cache/records',
  recordsBrowse: '@offline_cache/records_browse',
  wsoRecords: '@offline_cache/wso_records',
  wsoRecordsFiltered: '@offline_cache/wso_records_filtered',
  wsoList: '@offline_cache/wso_list',
  athleteResultsBrowse: '@offline_cache/athlete_results_browse',
  adaptiveRecords: '@offline_cache/adaptive_records',
  nationalRankings: '@offline_cache/national_rankings',
  clubs: '@offline_cache/clubs',
  clubAthletes: '@offline_cache/club_athletes',
  clubMeets: '@offline_cache/club_meets',
  clubMeetStats: '@offline_cache/club_meet_stats',
} as const;

function isOfflineCacheEntry(value: unknown): value is StoredOfflineCacheEntry {
  if (!isRecord(value) || !('data' in value)) return false;
  return typeof value.lastSynced === 'number' && Number.isFinite(value.lastSynced);
}

function withTag<E extends object>(entry: E, tag: string | null): E & { tag?: string } {
  return tag === null ? entry : { ...entry, tag };
}

function storedEntry<T>(entry: OfflineCacheEntry<T>): StoredOfflineCacheEntry {
  const tag = encodePersistedTag(entry.tag);
  return tag === undefined
    ? { data: entry.data, lastSynced: entry.lastSynced }
    : { data: entry.data, lastSynced: entry.lastSynced, tag };
}

const REPLACE_UNREADABLE_CACHE_AFTER_MS = 5 * 60 * 1000;

const unreadableSince = new Map<string, number>();

const hasStayedUnreadable = (key: string) =>
  Date.now() - (unreadableSince.get(key) ?? Date.now()) >= REPLACE_UNREADABLE_CACHE_AFTER_MS;

const readRaw = (key: string) =>
  storedText(key).pipe(
    Effect.tap(() => Effect.sync(() => unreadableSince.delete(key))),
    Effect.tapError(() =>
      Effect.sync(() => {
        if (!unreadableSince.has(key)) unreadableSince.set(key, Date.now());
      }),
    ),
    Effect.uninterruptible,
  );

function parseStoredEntry(stored: string): OfflineCacheEntry<unknown> | null {
  try {
    const parsed: unknown = JSON.parse(stored);
    if (!isOfflineCacheEntry(parsed)) return null;
    const tag = typeof parsed.tag === 'string' ? parsed.tag : undefined;
    return withTag({ data: parsed.data, lastSynced: parsed.lastSynced }, decodePersistedTag(tag));
  } catch (error) {
    console.error('Error reading offline cache:', error);
    return null;
  }
}

const readStoredEntry = (key: string) => readRaw(key).pipe(Effect.map((stored) => (stored ? parseStoredEntry(stored) : null)));

const readEntryIfPossible = (key: string) =>
  readStoredEntry(key).pipe(Effect.catch(loggedAs(null, 'Error reading offline cache:')));

const written = Effect.fnUntraced(function* <T>(key: string, data: T, tag: string | null = null) {
  const entry: OfflineCacheEntry<T> = withTag({ data, lastSynced: Date.now() }, tag);
  yield* storeJson(key, storedEntry(entry));
  return entry;
});

export const cacheCleared = (key: string) => removeStored(key).pipe(tallied('Error clearing offline cache:'));

export async function getOfflineCache<T>(key: string, read: ReadCached<T>): Promise<OfflineCacheEntry<T> | null> {
  const entry = await promised(readEntryIfPossible(key));
  if (!entry) return null;
  const data = read(entry.data);
  return data === undefined ? null : withTag({ data, lastSynced: entry.lastSynced }, entry.tag ?? null);
}

export async function getOfflineCacheSyncedAt(key: string): Promise<number | null> {
  return (await promised(readStoredEntry(key)))?.lastSynced ?? null;
}

export function setOfflineCache<T>(key: string, data: T, tag: string | null = null): Promise<OfflineCacheEntry<T>> {
  return promised(written(key, data, tag));
}

export function clearOfflineCache(key: string): Promise<void> {
  return promised(removeStored(key));
}

const browseCacheWrites = createKeyedWriteChain();

type BoundedCacheRecord = { key: string; data: unknown; lastSynced: number; tag?: string };

function isBoundedCacheRecord(value: unknown): value is BoundedCacheRecord {
  return (
    isRecord(value) &&
    typeof value.key === 'string' &&
    'data' in value &&
    typeof value.lastSynced === 'number' &&
    Number.isFinite(value.lastSynced)
  );
}

function readBoundedRecords(entry: OfflineCacheEntry<unknown> | null): BoundedCacheRecord[] {
  if (!entry) return [];
  const { data, lastSynced } = entry;
  if (Array.isArray(data)) return data.filter(isBoundedCacheRecord);
  if (isRecord(data)) {
    return Object.entries(data).map(([key, value]) => ({ key, data: value, lastSynced }));
  }
  return [];
}

export const boundedCacheEntry = Effect.fnUntraced(function* <T>(cacheKey: string, entryKey: string, read: ReadCached<T>) {
  const records = readBoundedRecords(yield* readEntryIfPossible(cacheKey));
  const record = records.find((r) => r.key === entryKey);
  if (!record) return null;
  const data = read(record.data);
  if (data === undefined) return null;
  return withTag({ data, lastUpdatedAt: record.lastSynced }, decodePersistedTag(record.tag));
});

export function readBoundedCacheEntry<T>(
  cacheKey: string,
  entryKey: string,
  read: ReadCached<T>,
): Promise<{ data: T; lastUpdatedAt: number; tag?: string } | null> {
  return promised(boundedCacheEntry(cacheKey, entryKey, read));
}

export async function readBoundedCacheKeys(cacheKey: string): Promise<string[]> {
  return readBoundedRecords(await promised(readEntryIfPossible(cacheKey))).map((r) => r.key);
}

const inCacheTurn = <A, E>(cacheKey: string, work: Effect.Effect<A, E>) => inTurn((task) => browseCacheWrites(cacheKey, task), work);

const boundedEntryWritten = Effect.fnUntraced(function* <T>(cacheKey: string, entryKey: string, data: T, maxEntries: number, tag: string | null) {
  const lastSynced = Date.now();
  const entry = withTag({ data, lastUpdatedAt: lastSynced }, tag);
  const stored = yield* Effect.result(readStoredEntry(cacheKey));
  if (Result.isFailure(stored)) {
    yield* logged(`Could not read ${cacheKey} before writing to it:`)(stored.failure);
    if (!hasStayedUnreadable(cacheKey)) return entry;
  }
  const kept = readBoundedRecords(Result.getOrElse(stored, () => null)).filter((r) => r.key !== entryKey);
  const storedTag = encodePersistedTag(tag);
  const record: BoundedCacheRecord =
    storedTag === undefined ? { key: entryKey, data, lastSynced } : { key: entryKey, data, lastSynced, tag: storedTag };
  yield* written(cacheKey, [...kept.slice(Math.max(0, kept.length - (maxEntries - 1))), record]);
  return entry;
});

export const boundedCacheEntryWritten = <T>(cacheKey: string, entryKey: string, data: T, maxEntries: number, tag: string | null = null) =>
  inCacheTurn(cacheKey, boundedEntryWritten(cacheKey, entryKey, data, maxEntries, tag));

export async function writeBoundedCacheEntry<T>(
  cacheKey: string,
  entryKey: string,
  data: T,
  maxEntries: number,
  tag: string | null = null,
): Promise<{ data: T; lastUpdatedAt: number; tag?: string }> {
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new Error(`Bounded cache ${cacheKey} needs maxEntries >= 1, got ${maxEntries}`);
  }
  return promised(boundedCacheEntryWritten(cacheKey, entryKey, data, maxEntries, tag));
}

const boundedEntryRemoved = Effect.fnUntraced(function* (cacheKey: string, entryKey: string) {
  const entry = yield* readEntryIfPossible(cacheKey);
  if (!entry) return;
  const records = readBoundedRecords(entry);
  const kept = records.filter((r) => r.key !== entryKey);
  if (kept.length === records.length) return;
  if (kept.length === 0) yield* cacheCleared(cacheKey);
  else yield* written(cacheKey, kept);
});

export function removeBoundedCacheEntry(cacheKey: string, entryKey: string): Promise<void> {
  return promised(inCacheTurn(cacheKey, boundedEntryRemoved(cacheKey, entryKey)));
}

export const BROWSE_CACHE_KEYS = [
  OFFLINE_CACHE_KEYS.recordsBrowse,
  OFFLINE_CACHE_KEYS.nationalRankings,
  OFFLINE_CACHE_KEYS.clubs,
  OFFLINE_CACHE_KEYS.clubAthletes,
  OFFLINE_CACHE_KEYS.clubMeets,
  OFFLINE_CACHE_KEYS.clubMeetStats,
  OFFLINE_CACHE_KEYS.wsoRecordsFiltered,
  OFFLINE_CACHE_KEYS.wsoList,
  OFFLINE_CACHE_KEYS.athleteResultsBrowse,
  OFFLINE_CACHE_KEYS.qualifyingTotalsBrowse,
  OFFLINE_CACHE_KEYS.qualifyingTotalCategories,
] as const;

export const browseCachesCleared = Effect.forEach(BROWSE_CACHE_KEYS, (key) => inCacheTurn(key, cacheCleared(key))).pipe(Effect.map(totalTally));

export function clearBrowseCaches(): Promise<ClearTally> {
  return promised(browseCachesCleared);
}
