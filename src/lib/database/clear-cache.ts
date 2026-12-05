import { clearCachedMeetsList } from '@/lib/database/meet-cache-eviction';
import { claimOfflineBulk, releaseOfflineBulk } from '@/lib/database/offline-activity';
import { clearBrowseCaches } from '@/lib/database/offline-cache';
import { refreshOfflineDownloads } from '@/lib/database/offline-refresh';
import { clearAllAthleteHistory } from '@/lib/database/athlete-history-clears';
import { clearAllMeetData } from '@/lib/database/meet-data-clears';
import { getExplicitMeetDownloadEntries } from '@/lib/database/meet-downloads-registry';
import { hasMeetEnded } from '@/lib/database/downloaded-meet-expiry';
import { awaitServerClock, getTrustedNow } from '@/lib/api/server-clock';
import { isNetworkAvailable } from '@/lib/networkUtils';

export type ClearCacheOutcome =
  | { status: 'cleared' }
  | { status: 'offline' }
  | { status: 'busy' }
  | { status: 'refresh-failed'; error: unknown }
  | { status: 'downloads-failed'; failed: string[] }
  | { status: 'clear-incomplete'; failed: number };

export interface ClearCacheDeps {
  refreshAvailableMeets: () => Promise<void>;
  refreshSelectedMeet: () => Promise<void>;
}

export async function clearCachedMeetData(deps: ClearCacheDeps): Promise<ClearCacheOutcome> {
  if (!(await isNetworkAvailable())) return { status: 'offline' };

  if (claimOfflineBulk('delete') !== 'claimed') return { status: 'busy' };
  try {
    await awaitServerClock();
    const now = getTrustedNow()?.getTime();
    const downloads = (await getExplicitMeetDownloadEntries()).filter(
      ({ endDate }) => !(now !== undefined && endDate && hasMeetEnded(endDate, now)),
    );
    const { failed: notCleared } = await clearAllMeetData();
    await clearAllAthleteHistory();
    await clearCachedMeetsList();
    await clearBrowseCaches();

    let refreshError: { error: unknown } | null = null;
    try {
      await deps.refreshAvailableMeets();
    } catch (error) {
      refreshError = { error };
    }
    let failedDownloads: string[] = [];
    if (downloads.length > 0) {
      try {
        const refreshed = await refreshOfflineDownloads(
          [],
          downloads.map(({ meet, endDate }) => ({ name: meet, endDate })),
        );
        failedDownloads =
          refreshed.status === 'offline' ? downloads.map(({ meet }) => meet) : refreshed.failed;
      } catch (error) {
        console.error('Clear Cache could not re-download offline meets:', error);
        failedDownloads = downloads.map(({ meet }) => meet);
      }
    }
    try {
      await deps.refreshSelectedMeet();
    } catch (error) {
      refreshError ??= { error };
    }

    if (notCleared > 0) return { status: 'clear-incomplete', failed: notCleared };
    if (failedDownloads.length > 0) return { status: 'downloads-failed', failed: failedDownloads };
    if (refreshError) return { status: 'refresh-failed', error: refreshError.error };
    return { status: 'cleared' };
  } finally {
    releaseOfflineBulk('delete');
  }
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
        message: `Cache cleared, but ${outcome.failed.length === 1 ? 'an offline download' : `${outcome.failed.length} offline downloads`} could not be re-downloaded. Download ${outcome.failed.length === 1 ? 'it' : 'them'} again from Offline Data.`,
      };
  }
}
