import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { logged, storage, storedText } from '@/lib/device-storage';
import { bugsAsFailures, promised } from '@/lib/effects';
import { readRecordsData, readRecordsDataByKey, readStringList } from './cached-shapes';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { RecordsData } from '@/types/records';
import { boundedCacheEntry, boundedCacheEntryWritten, OFFLINE_CACHE_KEYS, offlineCopy, offlineCopySaved } from './offline-cache';
import { wsoAgeGroups, wsoListTagged, wsoRecordsTagged, type ApiWsoRecordRow } from '@/lib/api/reference-api';
import { newestOffline, NothingDownloaded, resourceEntry, taggedReadOnline, untagged } from './tagged-read';
import { filterRecordsData } from './records-filter';

type WSORecordsCache = Record<string, RecordsData>;

export const MAX_OFFLINE_WSO_COUNT = 100;

export const MAX_CACHED_WSO_RECORD_VIEWS = 30;

const downloadedWsos = offlineCopy(OFFLINE_CACHE_KEYS.wsoRecords, readRecordsDataByKey);

function getFilteredCacheKey(wso: string, ageGroup: string, gender: 'Men' | 'Women') {
  return [wso, ageGroup, gender].join(':');
}

const downloadedWsoRecords = (wso: string) =>
  downloadedWsos.pipe(
    Effect.map((cached) => {
      const data = cached?.data?.[wso];
      return data ? { data, lastUpdatedAt: cached.lastSynced } : null;
    }),
  );

const downloadedWsoView = (wso: string, ageGroup: string, gender: 'Men' | 'Women') =>
  downloadedWsoRecords(wso).pipe(
    Effect.map((downloaded) => (downloaded ? { ...downloaded, data: filterRecordsData(downloaded.data, ageGroup, gender) } : null)),
  );

const latestWsoRecords = (knownTag: string | null, wso: string, ageGroup?: string, gender?: 'Men' | 'Women') =>
  taggedReadOnline(wsoRecordsTagged(knownTag, wso, ageGroup, gender), mapWsoRecordRows);

function mapWsoRecordRows(rows: readonly Readonly<ApiWsoRecordRow>[]): RecordsData {
  const completeRows = rows.filter(
    (row): row is Readonly<ApiWsoRecordRow> & { age_category: string; weight_class: string } =>
      Boolean(row.age_category && row.weight_class),
  );
  const ageGroups = Array.from(new Set(completeRows.map((row) => row.age_category)));

  const result: RecordsData = {};
  ageGroups.forEach((g) => {
    result[g] = { Men: [], Women: [] };
  });

  completeRows.forEach((row) => {
    const ageKey = row.age_category;
    const genderKey = row.gender;
    if (!result[ageKey]) return;
    if (genderKey !== 'Men' && genderKey !== 'Women') return;

    result[ageKey][genderKey].push({
      weightClass: row.weight_class,
      snatchRecord: row.snatch_record,
      cjRecord: row.cj_record,
      totalRecord: row.total_record,
    });
  });

  return result;
}

const latestWsoList = (knownTag: string | null) => taggedReadOnline(wsoListTagged(knownTag), sortWsoNames);

function sortWsoNames(wsos: readonly string[]): string[] {
  return [...wsos].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

const downloadedWsoList = downloadedWsos.pipe(
  Effect.map((downloaded) => {
    const names = sortWsoNames(Object.keys(downloaded?.data ?? {}));
    return downloaded && names.length > 0 ? { data: names, lastUpdatedAt: downloaded.lastSynced } : null;
  }),
);

const browsedWsoList = offlineCopy(OFFLINE_CACHE_KEYS.wsoList, readStringList).pipe(
  Effect.map((browsed) => (browsed && browsed.data.length > 0 ? resourceEntry(browsed) : null)),
);

export const LAST_WSO_STORAGE_KEY = '@wso_records_last_wso';

const rememberedWso = storedText(LAST_WSO_STORAGE_KEY).pipe(
  Effect.map((stored) => (stored && stored.trim().length > 0 ? stored : null)),
);

export function readRememberedWso(): Promise<string | null> {
  return promised(rememberedWso);
}

export function wsoToShow(current: string, remembered: string | null, available: readonly string[]): string | null {
  const listed = (wso: string) => available.length === 0 || available.includes(wso);
  if (current && listed(current)) return current;
  if (remembered && listed(remembered)) return remembered;
  return available[0] ?? null;
}

const wsoRemembered = (wso: string) =>
  storage(() => AsyncStorage.setItem(LAST_WSO_STORAGE_KEY, wso)).pipe(Effect.catch(logged('Could not remember the WSO', 'warn')));

export async function rememberWso(wso: string): Promise<void> {
  if (wso.trim().length > 0) await promised(wsoRemembered(wso));
}

class TooManyWsos extends Data.TaggedError('TooManyWsos')<{ message: string }> {}

const wsoRecordsDownloaded = Effect.gen(function* () {
  const wsos = yield* untagged(latestWsoList(null), '/data/wso/');
  if (wsos.length === 0) return yield* new NothingDownloaded({ message: 'WSO records download returned no WSOs' });
  if (wsos.length > MAX_OFFLINE_WSO_COUNT) {
    return yield* new TooManyWsos({ message: `WSO list has ${wsos.length} entries, more than ${MAX_OFFLINE_WSO_COUNT}` });
  }

  const nextCache: WSORecordsCache = {};
  for (const wso of wsos) {
    nextCache[wso] = yield* untagged(latestWsoRecords(null, wso), '/data/wso/records');
  }
  yield* offlineCopySaved(OFFLINE_CACHE_KEYS.wsoRecords, nextCache);
});

export function downloadWSORecordsForOffline(): Promise<void> {
  return promised(wsoRecordsDownloaded);
}

export const wsoRecordsResource = createMutableResource<RecordsData, [string, string, 'Men' | 'Women']>({
  getKey: (wso, ageGroup, gender) => `${OFFLINE_CACHE_KEYS.wsoRecords}:${wso}:${ageGroup}:${gender}`,
  loadCached: (wso, ageGroup, gender) =>
    newestOffline(
      downloadedWsoView(wso, ageGroup, gender),
      boundedCacheEntry(OFFLINE_CACHE_KEYS.wsoRecordsFiltered, getFilteredCacheKey(wso, ageGroup, gender), readRecordsData),
    ),
  source: {
    kind: 'tagged',
    fetch: latestWsoRecords,
    persist: (data, tag, wso, ageGroup, gender) =>
      boundedCacheEntryWritten(
        OFFLINE_CACHE_KEYS.wsoRecordsFiltered,
        getFilteredCacheKey(wso, ageGroup, gender),
        data,
        MAX_CACHED_WSO_RECORD_VIEWS,
        tag,
      ),
  },
});

export const wsoListResource = createMutableResource<string[], []>({
  getKey: () => `${OFFLINE_CACHE_KEYS.wsoRecords}:list`,
  loadCached: () => newestOffline(downloadedWsoList, browsedWsoList),
  source: {
    kind: 'tagged',
    fetch: latestWsoList,
    persist: (data, tag) =>
      data.length === 0 ? Effect.succeed(null) : offlineCopySaved(OFFLINE_CACHE_KEYS.wsoList, data, tag).pipe(Effect.map(resourceEntry)),
  },
});

const ageGroupsOf = (wso: string) =>
  wsoAgeGroups(wso).pipe(
    bugsAsFailures,
    Effect.catch((failure) =>
      downloadedWsoRecords(wso).pipe(
        Effect.flatMap((cached) => (cached ? Effect.succeed(Object.keys(cached.data)) : Effect.fail(failure))),
      ),
    ),
  );

export async function fetchWSOAgeGroups(wso: string): Promise<string[]> {
  return wso ? promised(ageGroupsOf(wso)) : [];
}
