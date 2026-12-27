import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Atom from 'effect/reactivity/Atom';

import type { Meet } from '@/data/types/meet';
import { viewAtom } from '@/lib/data/view-atom';
import { allAthleteHistoryCleared } from '@/lib/database/athlete-history-clears';
import { downloadsToRefresh, savedMeetDownloads } from '@/lib/database/downloaded-meet-expiry';
import { everyMeetCleared } from '@/lib/database/meet-data-clears';
import { recordedDownloads } from '@/lib/database/meet-downloads-registry';
import type { CurrentMeets } from '@/lib/database/meets-list-cache';
import { downloadSyncTime } from '@/lib/database/meet-package-health';
import { browseCachesCleared } from '@/lib/database/offline-cache';
import { captureClearEpoch } from '@/lib/database/offline-clears';
import { downloadStatus, OFFLINE_DATASETS, offlineDatasetStatuses, offlineDatasetsCleared } from '@/lib/database/offline-datasets';
import { offlineDownloadsRefreshed } from '@/lib/database/offline-refresh';
import { logged, totalTally } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { getMeetDownloadId, type DownloadStatus, type DownloadStatusesLoad } from '@/utils/offline';

type DownloadView = {
  downloadStatuses: Record<string, DownloadStatus>;
  statusesLoad: DownloadStatusesLoad;
};

const downloadStatusesFor = Effect.fnUntraced(function* (availableMeets: readonly Meet[]) {
  const [datasets, downloads] = yield* Effect.all([offlineDatasetStatuses, recordedDownloads], { concurrency: 'unbounded' });
  const meets = new Set(downloads.map(({ meet }) => meet));
  const statuses: Record<string, DownloadStatus> = datasets;
  for (const { name } of availableMeets) {
    statuses[getMeetDownloadId(name)] = meets.has(name)
      ? yield* downloadStatus(name, downloadSyncTime(name), true)
      : { isDownloaded: false, lastSynced: null };
  }
  return statuses;
});

export function offlineData() {
  const view = viewAtom<DownloadView>({ downloadStatuses: {}, statusesLoad: 'loading' });
  const loaded = (availableMeets: readonly Meet[]) =>
    downloadStatusesFor(availableMeets).pipe(
      bugsAsFailures,
      Effect.matchEffect({
        onSuccess: (downloadStatuses) => Atom.set(view, { downloadStatuses, statusesLoad: 'loaded' }),
        onFailure: (failure) => logged('Failed to load offline download statuses:')(failure).pipe(
          Effect.andThen(Atom.update(view, (current): DownloadView => ({ ...current, statusesLoad: 'failed' }))),
        ),
      }),
    );
  return { view, loaded };
}

export const savedDownloadsRefreshed = Effect.fnUntraced(function* (currentMeets: CurrentMeets) {
  const requestedAt = captureClearEpoch();
  const [datasets, meets] = yield* Effect.all([offlineDatasetStatuses, savedMeetDownloads(currentMeets)], { concurrency: 'unbounded' });
  return yield* offlineDownloadsRefreshed(
    OFFLINE_DATASETS.filter(({ id }) => datasets[id].isDownloaded || datasets[id].isUnreadable),
    downloadsToRefresh(meets),
    requestedAt,
  );
});

class OfflineDeleteIncomplete extends Data.TaggedError('OfflineDeleteIncomplete')<{ message: string }> {}

export const offlineDataDeleted = Effect.gen(function* () {
  const { failed } = totalTally(yield* Effect.all([offlineDatasetsCleared, browseCachesCleared, everyMeetCleared, allAthleteHistoryCleared]));
  if (failed > 0) return yield* new OfflineDeleteIncomplete({ message: `Could not clear ${failed} part(s) of the offline data` });
});
