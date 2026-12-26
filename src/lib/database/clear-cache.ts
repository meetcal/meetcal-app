import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { cachedMeetsListCleared } from '@/lib/database/meet-cache-eviction';
import { claimOfflineBulk, releaseOfflineBulk } from '@/lib/database/offline-activity';
import { browseCachesCleared } from '@/lib/database/offline-cache';
import { offlineDownloadsRefreshed } from '@/lib/database/offline-refresh';
import { allAthleteHistoryCleared } from '@/lib/database/athlete-history-clears';
import { everyMeetCleared } from '@/lib/database/meet-data-clears';
import { recordedDownloads } from '@/lib/database/meet-downloads-registry';
import { hasMeetEnded } from '@/lib/database/downloaded-meet-expiry';
import { captureClearEpoch } from '@/lib/database/offline-clears';
import { awaitServerClock, getTrustedNow } from '@/lib/api/server-clock';
import { attempting, promised, thrownError } from '@/lib/effects';
import { totalTally } from '@/lib/device-storage';
import { isNetworkAvailable } from '@/lib/networkUtils';

export type ClearCacheOutcome =
  | { status: 'cleared' }
  | { status: 'offline' }
  | { status: 'busy' }
  | { status: 'refresh-failed'; error: unknown }
  | { status: 'downloads-failed'; failed: string[]; notCleared: number }
  | { status: 'clear-incomplete'; failed: number };

export interface ClearCacheDeps {
  refreshAvailableMeets: () => Promise<void>;
  refreshSelectedMeet: () => Promise<void>;
}

type RecordedDownload = Effect.Success<typeof recordedDownloads>[number];

const downloadsToKeep = Effect.gen(function* () {
  yield* Effect.promise(() => awaitServerClock());
  const now = getTrustedNow()?.getTime();
  const downloads = yield* recordedDownloads;
  return downloads.filter(({ endDate }) => !(now !== undefined && endDate && hasMeetEnded(endDate, now)));
});

const downloadedAgain = Effect.fnUntraced(function* (downloads: readonly RecordedDownload[]) {
  if (downloads.length === 0) return [];
  const refreshed = yield* offlineDownloadsRefreshed(
    [],
    downloads.map(({ meet, endDate }) => ({ name: meet, endDate })),
    captureClearEpoch(),
  );
  return refreshed.status === 'offline' ? downloads.map(({ meet }) => meet) : refreshed.failed;
});

const screenRefreshed = (refresh: () => Promise<void>) => Effect.result(attempting(refresh));

const cacheClearedAndRefilled = Effect.fnUntraced(function* (deps: ClearCacheDeps) {
  const downloads = yield* downloadsToKeep;
  const { failed: notCleared } = totalTally(
    yield* Effect.all([everyMeetCleared, allAthleteHistoryCleared, cachedMeetsListCleared, browseCachesCleared]),
  );

  const availableMeets = yield* screenRefreshed(deps.refreshAvailableMeets);
  const failedDownloads = yield* downloadedAgain(downloads);
  const selectedMeet = yield* screenRefreshed(deps.refreshSelectedMeet);

  if (failedDownloads.length > 0) return { status: 'downloads-failed', failed: failedDownloads, notCleared } satisfies ClearCacheOutcome;
  if (notCleared > 0) return { status: 'clear-incomplete', failed: notCleared } satisfies ClearCacheOutcome;
  const failedRefresh = [availableMeets, selectedMeet].find(Result.isFailure);
  if (failedRefresh) return { status: 'refresh-failed', error: thrownError(failedRefresh.failure) } satisfies ClearCacheOutcome;
  return { status: 'cleared' } satisfies ClearCacheOutcome;
});

const cacheCleared = Effect.fnUntraced(function* (deps: ClearCacheDeps) {
  if (!(yield* Effect.promise(() => isNetworkAvailable()))) return { status: 'offline' } satisfies ClearCacheOutcome;
  if (claimOfflineBulk('delete') !== 'claimed') return { status: 'busy' } satisfies ClearCacheOutcome;
  return yield* cacheClearedAndRefilled(deps).pipe(Effect.ensuring(Effect.sync(() => releaseOfflineBulk('delete'))));
});

export function clearCachedMeetData(deps: ClearCacheDeps): Promise<ClearCacheOutcome> {
  return promised(cacheCleared(deps));
}

export function clearCacheToast(outcome: ClearCacheOutcome): {
  type: 'success' | 'error';
  message: string;
} {
  switch (outcome.status) {
    case 'cleared':
      return { type: 'success', message: 'Cached meet data has been cleared and refreshed.' };
    case 'offline':
      return {
        type: 'error',
        message: 'You are offline. Connect to the internet to clear and re-download cached meet data.',
      };
    case 'busy':
      return {
        type: 'error',
        message: 'Offline data is still downloading or being removed. Try again when it finishes.',
      };
    case 'refresh-failed':
      return {
        type: 'error',
        message: 'Cache cleared, but fresh meet data could not be downloaded. Pull to refresh or try again.',
      };
    case 'clear-incomplete':
      return {
        type: 'error',
        message: 'Some cached meet data could not be cleared. Try Clear Cache again.',
      };
    case 'downloads-failed':
      return {
        type: 'error',
        message: `${outcome.notCleared > 0 ? 'Some cached meet data could not be cleared, and' : 'Cache cleared, but'} ${outcome.failed.length === 1 ? 'an offline download' : `${outcome.failed.length} offline downloads`} could not be re-downloaded. Download ${outcome.failed.length === 1 ? 'it' : 'them'} again from Offline Data.`,
      };
  }
}
