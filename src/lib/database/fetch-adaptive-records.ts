import { readRecordsData } from './cached-shapes';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { RecordsData, WeightClassRecord } from '@/types/records';
import {
  getOfflineCache,
  OFFLINE_CACHE_KEYS,
  replaceOfflineCache,
  setOfflineCache,
} from './offline-cache';
import { fetchApiAdaptiveRecords, type ApiAdaptiveRecordRow } from '@/lib/api/reference-api';
import { requireNetwork, resourceEntry } from './tagged-read';
import { weightClassSort } from './weight-class-sort';

type Gender = 'Men' | 'Women';

const AGE_GROUP_KEY = 'Adaptive';

async function fetchAdaptiveRecordsForGender(gender: Gender): Promise<WeightClassRecord[]> {
  const rows = await fetchApiAdaptiveRecords(gender, 'BWL');
  const records = rows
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

  records.sort((a, b) => weightClassSort(a.weightClass, b.weightClass));
  return records;
}

export function adaptiveRecordsFor(data: RecordsData, gender: Gender): WeightClassRecord[] {
  return data[AGE_GROUP_KEY]?.[gender] ?? [];
}

async function readAdaptiveRecordsCache() {
  return resourceEntry(await getOfflineCache(OFFLINE_CACHE_KEYS.adaptiveRecords, readRecordsData));
}

async function fetchAdaptiveRecordsFresh(): Promise<RecordsData> {
  await requireNetwork();

  const [menRecords, womenRecords] = await Promise.all([
    fetchAdaptiveRecordsForGender('Men'),
    fetchAdaptiveRecordsForGender('Women'),
  ]);
  return { [AGE_GROUP_KEY]: { Men: menRecords, Women: womenRecords } };
}

function isAdaptiveRecordsDataEmpty(data: RecordsData): boolean {
  const group = data[AGE_GROUP_KEY];
  return !group || group.Men.length + group.Women.length === 0;
}

async function persistAdaptiveRecords(data: RecordsData) {
  if (isAdaptiveRecordsDataEmpty(data)) return null;
  return resourceEntry(await setOfflineCache(OFFLINE_CACHE_KEYS.adaptiveRecords, data));
}

export async function downloadAdaptiveRecordsForOffline(): Promise<void> {
  const data = await fetchAdaptiveRecordsFresh();
  if (isAdaptiveRecordsDataEmpty(data)) {
    throw new Error('Adaptive records download returned no rows');
  }
  await replaceOfflineCache(OFFLINE_CACHE_KEYS.adaptiveRecords, data);
}

export const adaptiveRecordsResource = createMutableResource<RecordsData, []>({
  getKey: () => OFFLINE_CACHE_KEYS.adaptiveRecords,
  loadCached: () => readAdaptiveRecordsCache(),
  source: {
    kind: 'plain',
    fetch: () => fetchAdaptiveRecordsFresh(),
    persist: (data) => persistAdaptiveRecords(data),
  },
});
