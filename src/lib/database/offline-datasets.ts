import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import type { MeetName } from '@/data/types/meet';
import { adaptiveRecordsDownloaded } from '@/lib/database/fetch-adaptive-records';
import { qualifyingTotalsDownloaded } from '@/lib/database/fetch-qualifying-totals';
import { recordsDownloaded } from '@/lib/database/fetch-records';
import { standardsDownloaded } from '@/lib/database/fetch-standards';
import { wsoRecordsDownloaded } from '@/lib/database/fetch-wso-records';
import { intlRankingsDownloaded } from '@/lib/database/fetchIntlRankings';
import { type DownloadDateSource, downloadRecorded } from '@/lib/database/meet-downloads-registry';
import { prefetchMeetData } from '@/lib/database/meet-manager';
import { captureClearEpoch, type ClearEpoch } from './offline-clears';
import { unlessClearedSince } from './prefetch-requests';
import { trackingDownloadDates } from './pending-download-dates';
import { cacheCleared, offlineCacheSyncedAt, OFFLINE_CACHE_KEYS } from '@/lib/database/offline-cache';
import { loggedAs, totalTally } from '@/lib/device-storage';
import { attempting, bugsAsFailures } from '@/lib/effects';
import type { DownloadStatus } from '@/utils/offline';

export type RefreshableDownload = {
  id: string;
  title: string;
  download: Effect.Effect<void, unknown>;
};

type OfflineDataset = RefreshableDownload & {
  cacheKey: (typeof OFFLINE_CACHE_KEYS)[keyof typeof OFFLINE_CACHE_KEYS];
};

export const OFFLINE_DATASETS = [
  { id: 'standards', title: 'A/B Standards', cacheKey: OFFLINE_CACHE_KEYS.standards, download: standardsDownloaded },
  { id: 'adaptiveRecords', title: 'Adaptive Records', cacheKey: OFFLINE_CACHE_KEYS.adaptiveRecords, download: adaptiveRecordsDownloaded },
  { id: 'records', title: 'National & World Records', cacheKey: OFFLINE_CACHE_KEYS.records, download: recordsDownloaded },
  { id: 'intlRankings', title: 'International Rankings', cacheKey: OFFLINE_CACHE_KEYS.intlRankings, download: intlRankingsDownloaded },
  { id: 'qualifyingTotals', title: 'Qualifying Totals', cacheKey: OFFLINE_CACHE_KEYS.qualifyingTotals, download: qualifyingTotalsDownloaded },
  { id: 'wsoRecords', title: 'WSO Records', cacheKey: OFFLINE_CACHE_KEYS.wsoRecords, download: wsoRecordsDownloaded },
] as const satisfies readonly OfflineDataset[];

export type OfflineDatasetId = (typeof OFFLINE_DATASETS)[number]['id'];

type DatasetStatuses = Record<OfflineDatasetId, DownloadStatus>;

function coversEveryDataset(statuses: Partial<DatasetStatuses>): statuses is DatasetStatuses {
  return OFFLINE_DATASETS.every(({ id }) => statuses[id] !== undefined);
}

class MissingDatasetStatus extends Data.TaggedError('MissingDatasetStatus')<{ message: string }> {}

export const downloadStatus = <E>(name: string, syncedAt: Effect.Effect<number | null, E>, explicitlyDownloaded = false) =>
  syncedAt.pipe(
    Effect.map((lastSynced): DownloadStatus => ({ isDownloaded: explicitlyDownloaded || lastSynced !== null, lastSynced })),
    bugsAsFailures,
    Effect.catch(loggedAs<DownloadStatus>(
      { isDownloaded: explicitlyDownloaded, lastSynced: null, isUnreadable: true },
      `Could not read when ${name} was downloaded:`,
    )),
  );

export const offlineDatasetStatuses = Effect.gen(function* () {
  const entries = yield* Effect.forEach(
    OFFLINE_DATASETS,
    ({ id, cacheKey }) => downloadStatus(id, offlineCacheSyncedAt(cacheKey)).pipe(Effect.map((status) => [id, status] as const)),
    { concurrency: 'unbounded' },
  );
  const statuses: Partial<DatasetStatuses> = Object.fromEntries(entries);
  if (!coversEveryDataset(statuses)) return yield* new MissingDatasetStatus({ message: 'An offline dataset has no download status' });
  return statuses;
});

export const offlineDatasetsCleared = Effect.forEach(OFFLINE_DATASETS, ({ cacheKey }) => cacheCleared(cacheKey)).pipe(Effect.map(totalTally));

export type RefreshableMeet = DownloadDateSource & { name: MeetName; endDate?: string | null };

export const meetDownloaded = Effect.fnUntraced(function* (
  meet: RefreshableMeet,
  requestedAt?: ClearEpoch,
  options?: { forceHistoryRefresh?: boolean },
) {
  const wanted = unlessClearedSince(meet.name, requestedAt ?? captureClearEpoch());
  yield* wanted;
  yield* trackingDownloadDates([meet.name], meet.currentDates?.());
  yield* attempting(() => prefetchMeetData(meet.name, options));
  yield* wanted;
  const { name, endDate, currentDates, previous, uncertain } = meet;
  yield* downloadRecorded(name, endDate ?? undefined, currentDates && { currentDates, previous, uncertain });
  yield* wanted;
}, Effect.scoped);
