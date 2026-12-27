import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { cachedMeetsListCleared } from '@/lib/database/meet-cache-eviction';
import type { CurrentMeets } from '@/lib/database/meets-list-cache';
import { withOfflineBulk } from '@/lib/database/offline-activity';
import { browseCachesCleared } from '@/lib/database/offline-cache';
import type { RefreshableMeet } from '@/lib/database/offline-datasets';
import { offlineDownloadsRefreshed } from '@/lib/database/offline-refresh';
import { allAthleteHistoryCleared } from '@/lib/database/athlete-history-clears';
import { everyMeetCleared } from '@/lib/database/meet-data-clears';
import { downloadsToRefresh, savedMeetDownloads } from '@/lib/database/downloaded-meet-expiry';
import { captureClearEpoch } from '@/lib/database/offline-clears';
import { attempting, promised, thrownError } from '@/lib/effects';
import { totalTally } from '@/lib/device-storage';
import { networkObserved } from '@/lib/networkUtils';

class ConnectionUnconfirmed extends Data.TaggedError('ConnectionUnconfirmed')<{ message: string }> {}

export type ClearCacheOutcome =
  | { status: 'cleared' }
  | { status: 'offline' }
  | { status: 'busy' }
  | { status: 'refresh-failed'; error: unknown }
  | { status: 'downloads-failed'; failed: string[]; notCleared: number }
  | { status: 'clear-incomplete'; failed: number };

export interface ClearCacheDeps {
  currentMeets?: CurrentMeets;
  refreshAvailableMeets: () => Promise<void>;
  refreshSelectedMeet: () => Promise<void>;
}

const downloadedAgain = Effect.fnUntraced(function* (downloads: readonly RefreshableMeet[]) {
  if (downloads.length === 0) return [];
  const refreshed = yield* offlineDownloadsRefreshed([], downloads, captureClearEpoch());
  return refreshed.status === 'offline' ? downloads.map(({ name }) => name) : refreshed.failed;
});

const screenRefreshed = (refresh: () => Promise<void>) => Effect.result(attempting(refresh));

const cacheClearedAndRefilled = Effect.fnUntraced(function* (deps: ClearCacheDeps) {
  const downloads = yield* savedMeetDownloads(deps.currentMeets);
  const { failed: notCleared } = totalTally(
    yield* Effect.all([everyMeetCleared, allAthleteHistoryCleared, cachedMeetsListCleared, browseCachesCleared]),
  );

  const availableMeets = yield* screenRefreshed(deps.refreshAvailableMeets);
  const failedDownloads = yield* downloadedAgain(downloadsToRefresh(downloads));
  const selectedMeet = yield* screenRefreshed(deps.refreshSelectedMeet);

  if (failedDownloads.length > 0) return { status: 'downloads-failed', failed: failedDownloads, notCleared } satisfies ClearCacheOutcome;
  if (notCleared > 0) return { status: 'clear-incomplete', failed: notCleared } satisfies ClearCacheOutcome;
  const failedRefresh = [availableMeets, selectedMeet].find(Result.isFailure);
  if (failedRefresh) return { status: 'refresh-failed', error: thrownError(failedRefresh.failure) } satisfies ClearCacheOutcome;
  return { status: 'cleared' } satisfies ClearCacheOutcome;
});

const cacheCleared = Effect.fnUntraced(function* (deps: ClearCacheDeps) {
  const online = yield* networkObserved;
  if (online === null) return yield* Effect.fail(new ConnectionUnconfirmed({ message: 'Could not confirm connectivity before clearing cached meet data' }));
  if (!online) return { status: 'offline' } satisfies ClearCacheOutcome;
  return yield* withOfflineBulk('delete', Effect.scoped(cacheClearedAndRefilled(deps)), () => Effect.succeed({ status: 'busy' } satisfies ClearCacheOutcome));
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
