import { promised } from '@/test-support/promising';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { BROWSE_CACHE_KEYS, OFFLINE_CACHE_KEYS } from '@/lib/database/offline-cache';
import { offlineDatasetsCleared, OFFLINE_DATASETS, type OfflineDatasetId, offlineDatasetStatuses } from '@/lib/database/offline-datasets';
import type { DownloadStatus } from '@/utils/offline';

beforeEach(async () => {
  await AsyncStorage.clear();
});

const datasetKeys: string[] = OFFLINE_DATASETS.map(({ cacheKey }) => cacheKey);

describe('OFFLINE_DATASETS', () => {
  it('holds every cache key that is not a browse cache, once', () => {
    expect([...datasetKeys, ...BROWSE_CACHE_KEYS].sort()).toEqual(Object.values(OFFLINE_CACHE_KEYS).sort());
  });

  it('names each dataset once', () => {
    expect(new Set(OFFLINE_DATASETS.map(({ id }) => id)).size).toBe(OFFLINE_DATASETS.length);
  });
});

describe('offlineDatasetStatuses', () => {
  it('reads one status for each dataset', async () => {
    await AsyncStorage.setItem(OFFLINE_CACHE_KEYS.records, JSON.stringify({ data: { any: 'rows' }, lastSynced: 7 }));

    const statuses: Record<OfflineDatasetId, DownloadStatus> = await promised(offlineDatasetStatuses);

    expect(Object.keys(statuses)).toEqual(OFFLINE_DATASETS.map(({ id }) => id));
    expect(statuses.records).toEqual({ isDownloaded: true, lastSynced: 7 });
    expect(statuses.standards).toEqual({ isDownloaded: false, lastSynced: null });
  });
});

describe('offlineDatasetsCleared', () => {
  it('removes every downloaded dataset and leaves the browse caches', async () => {
    const [browseKey] = BROWSE_CACHE_KEYS;
    for (const key of [...datasetKeys, browseKey]) await AsyncStorage.setItem(key, 'stored');

    await promised(offlineDatasetsCleared);

    expect(await AsyncStorage.getAllKeys()).toEqual([browseKey]);
  });
});
