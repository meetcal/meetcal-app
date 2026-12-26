import * as Effect from 'effect/Effect';

import { promised } from '@/lib/effects';
import { readRecordsData } from './cached-shapes';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { RecordsData, WeightClassRecord } from '@/types/records';
import { OFFLINE_CACHE_KEYS, offlineCopy, offlineCopySaved } from './offline-cache';
import { adaptiveRecords, type ApiAdaptiveRecordRow } from '@/lib/api/reference-api';
import { networkRequired, NothingDownloaded, resourceEntry } from './tagged-read';

type Gender = 'Men' | 'Women';

const AGE_GROUP_KEY = 'Adaptive';

function mapAdaptiveRows(rows: readonly Readonly<ApiAdaptiveRecordRow>[]): WeightClassRecord[] {
  return rows
    .filter((row): row is Readonly<ApiAdaptiveRecordRow> & { weight_class: string } =>
      Boolean(row.weight_class),
    )
    .map((row) => ({
      weightClass: row.weight_class.endsWith('kg')
        ? row.weight_class
        : `${row.weight_class}kg`,
      snatchRecord: row.snatch,
      cjRecord: row.cj,
      totalRecord: row.total,
    }));
}

export function adaptiveRecordsFor(data: RecordsData, gender: Gender): WeightClassRecord[] {
  return data[AGE_GROUP_KEY]?.[gender] ?? [];
}

const adaptiveRecordsForGender = (gender: Gender) => adaptiveRecords(gender).pipe(Effect.map(mapAdaptiveRows));

const latestAdaptiveRecords = networkRequired.pipe(
  Effect.andThen(
    Effect.all({ Men: adaptiveRecordsForGender('Men'), Women: adaptiveRecordsForGender('Women') }, { concurrency: 'unbounded' }),
  ),
  Effect.map((records): RecordsData => ({ [AGE_GROUP_KEY]: records })),
);

function isAdaptiveRecordsDataEmpty(data: RecordsData): boolean {
  const group = data[AGE_GROUP_KEY];
  return !group || group.Men.length + group.Women.length === 0;
}

const adaptiveRecordsSaved = (data: RecordsData) => offlineCopySaved(OFFLINE_CACHE_KEYS.adaptiveRecords, data);

const adaptiveRecordsDownloaded = Effect.gen(function* () {
  const data = yield* latestAdaptiveRecords;
  if (isAdaptiveRecordsDataEmpty(data)) {
    return yield* new NothingDownloaded({ message: 'Adaptive records download returned no rows' });
  }
  yield* adaptiveRecordsSaved(data);
});

export function downloadAdaptiveRecordsForOffline(): Promise<void> {
  return promised(adaptiveRecordsDownloaded);
}

export const adaptiveRecordsResource = createMutableResource<RecordsData, []>({
  getKey: () => OFFLINE_CACHE_KEYS.adaptiveRecords,
  loadCached: () => offlineCopy(OFFLINE_CACHE_KEYS.adaptiveRecords, readRecordsData).pipe(Effect.map(resourceEntry)),
  source: {
    kind: 'plain',
    fetch: () => latestAdaptiveRecords,
    persist: (data) => (isAdaptiveRecordsDataEmpty(data) ? Effect.succeed(null) : adaptiveRecordsSaved(data).pipe(Effect.map(resourceEntry))),
  },
});
