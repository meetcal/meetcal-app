import * as Effect from 'effect/Effect';

import type { MeetName } from '@/data/types/meet';
import { downloadAdaptiveRecordsForOffline } from '@/lib/database/fetch-adaptive-records';
import { downloadQualifyingTotalsForOffline } from '@/lib/database/fetch-qualifying-totals';
import { downloadRecordsForOffline } from '@/lib/database/fetch-records';
import { downloadStandardsForOffline } from '@/lib/database/fetch-standards';
import { downloadWSORecordsForOffline } from '@/lib/database/fetch-wso-records';
import { downloadIntlRankingsForOffline } from '@/lib/database/fetchIntlRankings';
import { downloadRecorded } from '@/lib/database/meet-downloads-registry';
import { prefetchMeetData } from '@/lib/database/meet-manager';
import { captureClearEpoch, type ClearEpoch } from './offline-clears';
import { unlessClearedSince } from './prefetch-requests';
import { cacheCleared, getOfflineCacheSyncedAt, OFFLINE_CACHE_KEYS } from '@/lib/database/offline-cache';
import { totalTally, type ClearTally } from '@/lib/device-storage';
import { attempting, promised } from '@/lib/effects';
import type { DownloadStatus } from '@/utils/offline';

type OfflineDataset = {
  id: string;
  title: string;
  cacheKey: (typeof OFFLINE_CACHE_KEYS)[keyof typeof OFFLINE_CACHE_KEYS];
  download: () => Promise<void>;
};

export const OFFLINE_DATASETS = [
  { id: 'standards', title: 'A/B Standards', cacheKey: OFFLINE_CACHE_KEYS.standards, download: downloadStandardsForOffline },
  { id: 'adaptiveRecords', title: 'Adaptive Records', cacheKey: OFFLINE_CACHE_KEYS.adaptiveRecords, download: downloadAdaptiveRecordsForOffline },
  { id: 'records', title: 'National & World Records', cacheKey: OFFLINE_CACHE_KEYS.records, download: downloadRecordsForOffline },
  { id: 'intlRankings', title: 'International Rankings', cacheKey: OFFLINE_CACHE_KEYS.intlRankings, download: downloadIntlRankingsForOffline },
  { id: 'qualifyingTotals', title: 'Qualifying Totals', cacheKey: OFFLINE_CACHE_KEYS.qualifyingTotals, download: downloadQualifyingTotalsForOffline },
  { id: 'wsoRecords', title: 'WSO Records', cacheKey: OFFLINE_CACHE_KEYS.wsoRecords, download: downloadWSORecordsForOffline },
] as const satisfies readonly OfflineDataset[];

export type OfflineDatasetId = (typeof OFFLINE_DATASETS)[number]['id'];

type DatasetStatuses = Record<OfflineDatasetId, DownloadStatus>;

function coversEveryDataset(statuses: Partial<DatasetStatuses>): statuses is DatasetStatuses {
  return OFFLINE_DATASETS.every(({ id }) => statuses[id] !== undefined);
}

export async function readSyncTime(name: string, read: () => Promise<number | null>): Promise<number | null | 'unreadable'> {
  try {
    return await read();
  } catch (error) {
    console.error(`Could not read when ${name} was downloaded:`, error);
    return 'unreadable';
  }
}

export async function offlineDatasetStatuses(): Promise<DatasetStatuses> {
  const entries = await Promise.all(
    OFFLINE_DATASETS.map(async ({ id, cacheKey }): Promise<[OfflineDatasetId, DownloadStatus]> => {
      const lastSynced = await readSyncTime(id, () => getOfflineCacheSyncedAt(cacheKey));
      if (lastSynced === 'unreadable') return [id, { isDownloaded: false, lastSynced: null, isUnreadable: true }];
      return [id, { isDownloaded: lastSynced !== null, lastSynced }];
    }),
  );
  const statuses: Partial<DatasetStatuses> = Object.fromEntries(entries);
  if (!coversEveryDataset(statuses)) throw new Error('An offline dataset has no download status');
  return statuses;
}

export function clearOfflineDatasets(): Promise<ClearTally> {
  return promised(Effect.forEach(OFFLINE_DATASETS, ({ cacheKey }) => cacheCleared(cacheKey)).pipe(Effect.map(totalTally)));
}

export const meetDownloaded = (
  meet: { name: MeetName; endDate?: string | null },
  requestedAt: ClearEpoch,
  options?: { forceHistoryRefresh?: boolean },
) => {
  const wanted = unlessClearedSince(meet.name, requestedAt);
  return wanted.pipe(
    Effect.andThen(attempting(() => prefetchMeetData(meet.name, options))),
    Effect.andThen(wanted),
    Effect.andThen(downloadRecorded(meet.name, meet.endDate ?? undefined)),
    Effect.andThen(wanted),
  );
};

export function downloadMeetForOffline(meet: { name: MeetName; endDate?: string | null }): Promise<void> {
  return promised(meetDownloaded(meet, captureClearEpoch()));
}
