import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { bugsAsFailures, promised, thrownError } from '@/lib/effects';
import { readRecordsData, readRecordsDataByKey } from './cached-shapes';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { RecordsData } from '@/types/records';
import {
  boundedCacheEntry,
  boundedCacheEntryWritten,
  boundedCacheKeys,
  OFFLINE_CACHE_KEYS,
  offlineCopy,
  offlineCopySaved,
} from './offline-cache';
import { allRecords, recordCategories, recordsTagged, type ApiRecordRow } from '@/lib/api/reference-api';
import { networkRequired, newestOffline, NothingDownloaded, taggedReadOnline } from './tagged-read';

type RecordsCache = Record<string, RecordsData>;

const MAX_BROWSED_RECORD_FEDERATIONS = 8;

export const DEFAULT_RECORD_FEDERATION = 'USAW';

type CompleteRecordsRow = Readonly<ApiRecordRow> & {
  age_category: string;
  gender: string;
  weight_class: string;
  record_type: string;
};

function isCompleteRecordsRow(row: Readonly<ApiRecordRow>): row is CompleteRecordsRow {
  return Boolean(row.age_category && row.gender && row.weight_class && row.record_type);
}

function mapRowsToRecordsData(rows: readonly CompleteRecordsRow[]): RecordsData {
  const result: RecordsData = {};

  rows.forEach((row) => {
    const ageKey = row.age_category;
    if (!result[ageKey]) {
      result[ageKey] = { Men: [], Women: [] };
    }

    const genderProp = row.gender.toLowerCase() === 'men' ? 'Men' : 'Women';
    result[ageKey][genderProp].push({
      weightClass: row.weight_class,
      snatchRecord: row.snatch_record,
      cjRecord: row.cj_record,
      totalRecord: row.total_record,
    });
  });

  return result;
}

const downloadedRecords = offlineCopy(OFFLINE_CACHE_KEYS.records, readRecordsDataByKey);

const downloadedFederationRecords = (federation: string) =>
  downloadedRecords.pipe(
    Effect.map((downloaded) => {
      const data = downloaded?.data[federation];
      return data ? { data, lastUpdatedAt: downloaded.lastSynced } : null;
    }),
  );

const offlineFederationRecords = (federation: string) =>
  newestOffline(
    downloadedFederationRecords(federation),
    boundedCacheEntry(OFFLINE_CACHE_KEYS.recordsBrowse, federation, readRecordsData),
  );

function recordsByFederation(allRows: readonly Readonly<ApiRecordRow>[]): RecordsCache {
  const rowsByFederation = new Map<string, CompleteRecordsRow[]>();
  for (const row of allRows) {
    if (!isCompleteRecordsRow(row)) continue;
    const rows = rowsByFederation.get(row.record_type);
    if (rows) {
      rows.push(row);
    } else {
      rowsByFederation.set(row.record_type, [row]);
    }
  }
  const nextCache: RecordsCache = {};
  for (const [federation, rows] of rowsByFederation) {
    nextCache[federation] = mapRowsToRecordsData(rows);
  }
  return nextCache;
}

const recordsDownloaded = Effect.gen(function* () {
  yield* networkRequired;
  const records = recordsByFederation(yield* allRecords);
  if (Object.keys(records).length === 0) {
    return yield* new NothingDownloaded({ message: 'Records download returned no federations' });
  }
  yield* offlineCopySaved(OFFLINE_CACHE_KEYS.records, records);
});

export function downloadRecordsForOffline(): Promise<void> {
  return promised(recordsDownloaded);
}

export const federationRecordsResource = createMutableResource<
  RecordsData,
  [string]
>({
  getKey: (federation) => `${OFFLINE_CACHE_KEYS.records}:${federation}`,
  loadCached: offlineFederationRecords,
  source: {
    kind: 'tagged',
    fetch: (knownTag, federation) =>
      taggedReadOnline(recordsTagged(knownTag, { federation }), (rows) =>
        mapRowsToRecordsData(rows.filter(isCompleteRecordsRow).filter((row) => row.record_type === federation)),
      ),
    persist: (data, tag, federation) =>
      boundedCacheEntryWritten(OFFLINE_CACHE_KEYS.recordsBrowse, federation, data, MAX_BROWSED_RECORD_FEDERATIONS, tag),
  },
});

const categoriesOnline = networkRequired.pipe(Effect.andThen(recordCategories));

const ageGroupsOf = (federation: string) =>
  categoriesOnline.pipe(
    Effect.map((categories) => [
      ...new Set(categories.filter((category) => category.record_type === federation).map((category) => category.age_category)),
    ]),
    bugsAsFailures,
    Effect.catch(
      Effect.fnUntraced(function* (failure) {
        const cached = yield* offlineFederationRecords(federation);
        if (cached?.data) return Object.keys(cached.data);
        console.error(`Error fetching age groups for ${federation}:`, thrownError(failure));
        return yield* Effect.fail(failure);
      }),
    ),
  );

export async function fetchAgeGroups(federation: string): Promise<string[]> {
  return federation ? promised(ageGroupsOf(federation)) : [];
}

function sortRecordFederations(federations: Iterable<string>): string[] {
  return [...new Set(federations)].sort((a, b) => {
    if (a === b) return 0;
    if (a === DEFAULT_RECORD_FEDERATION) return -1;
    if (b === DEFAULT_RECORD_FEDERATION) return 1;
    return a.localeCompare(b);
  });
}

class NoFederations extends Data.TaggedError('NoFederations')<{ message: string }> {}

const offlineFederations = Effect.all([downloadedRecords, boundedCacheKeys(OFFLINE_CACHE_KEYS.recordsBrowse)], {
  concurrency: 'unbounded',
}).pipe(Effect.map(([downloaded, browsed]) => sortRecordFederations([...Object.keys(downloaded?.data ?? {}), ...browsed])));

const recordFederations = categoriesOnline.pipe(
  Effect.map((categories) => sortRecordFederations(categories.map((category) => category.record_type))),
  Effect.filterOrFail(
    (federations) => federations.length > 0,
    () => new NoFederations({ message: 'Records table returned no federations' }),
  ),
  bugsAsFailures,
  Effect.catch((failure) =>
    offlineFederations.pipe(Effect.flatMap((cached) => (cached.length > 0 ? Effect.succeed(cached) : Effect.fail(failure)))),
  ),
);

export function fetchRecordFederations(): Promise<string[]> {
  return promised(recordFederations);
}
