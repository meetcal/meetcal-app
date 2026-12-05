import { readRecordsData } from './cached-shapes';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { RecordsData, WeightClassRecord } from '@/types/records';
import { isNetworkAvailable } from '@/lib/networkUtils';
import {
  getOfflineCache,
  OFFLINE_CACHE_KEYS,
  replaceOfflineCache,
  setOfflineCache,
} from './offline-cache';
import { fetchApiAdaptiveRecords, type ApiAdaptiveRecordRow } from '@/lib/api/reference-api';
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
  const cached = await getOfflineCache(OFFLINE_CACHE_KEYS.adaptiveRecords, readRecordsData);
  if (!cached?.data) return null;
  return { data: cached.data, lastUpdatedAt: cached.lastSynced };
}

async function fetchAdaptiveRecordsFresh(): Promise<RecordsData> {
  const hasNetwork = await isNetworkAvailable();
  if (!hasNetwork) {
    throw new Error('Offline');
  }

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
  const entry = await setOfflineCache(OFFLINE_CACHE_KEYS.adaptiveRecords, data);
  return { data: entry.data, lastUpdatedAt: entry.lastSynced };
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
  fetchFresh: () => fetchAdaptiveRecordsFresh(),
  persistFresh: (data) => persistAdaptiveRecords(data),
});
