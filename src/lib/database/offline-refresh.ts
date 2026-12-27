import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { loggedAs } from '@/lib/device-storage';
import { bugsAsFailures, thrownError } from '@/lib/effects';
import { isNetworkAvailable } from '@/lib/networkUtils';
import { meetDownloaded, type RefreshableDownload, type RefreshableMeet } from '@/lib/database/offline-datasets';
import { SUBSCRIPTION_UNCHECKED_MESSAGE, SubscriptionUnchecked } from '@/lib/subscription-unchecked';
import { readableDownloadedMeetIds } from './meet-downloads-registry';
import { type ClearEpoch, waitForClears } from './offline-clears';
import { PrefetchCancelledError } from './prefetch-requests';

export type OfflineRefreshResult =
  | { status: 'offline' }
  | {
      status: 'done';
      refreshed: string[];
      failed: string[];
      connectionLost: boolean;
      subscriptionUnchecked: boolean;
    };

export const REFRESH_FAILURES_LISTED = 5;

const isOnline = Effect.promise(() => isNetworkAvailable());

const removalConfirmed = (meet: string) =>
  Effect.promise(() => waitForClears(meet)).pipe(
    Effect.andThen(readableDownloadedMeetIds),
    Effect.map((ids) => !ids.has(meet)),
    bugsAsFailures,
    Effect.catch(loggedAs(false, 'Could not confirm a cancelled download was removed:')),
  );

export const offlineDownloadsRefreshed = Effect.fnUntraced(function* (
  items: readonly RefreshableDownload[],
  meets: readonly RefreshableMeet[],
  requestedAt: ClearEpoch,
) {
  const steps = [
    ...items.map(({ title, download }) => ({ title, meet: null, refreshed: download })),
    ...meets.map((meet) => ({ title: meet.name, meet: meet.name, refreshed: meetDownloaded(meet, requestedAt, { forceHistoryRefresh: true }) })),
  ];

  if (!(yield* isOnline)) return { status: 'offline' } satisfies OfflineRefreshResult;

  const refreshed: string[] = [];
  const failed: string[] = [];
  let subscriptionUnchecked = false;
  for (const [index, step] of steps.entries()) {
    const outcome = yield* Effect.result(bugsAsFailures(step.refreshed));
    if (Result.isSuccess(outcome)) {
      refreshed.push(step.title);
      continue;
    }
    const error = thrownError(outcome.failure);
    if (error instanceof PrefetchCancelledError && step.meet !== null && (yield* removalConfirmed(step.meet))) continue;
    console.error('Offline refresh item failed:', { item: step.title, error });
    subscriptionUnchecked ||= error instanceof SubscriptionUnchecked;
    failed.push(step.title);
    if (yield* isOnline) continue;
    const skipped = steps.slice(index + 1).map(({ title }) => title);
    return { status: 'done', refreshed, failed: [...failed, ...skipped], connectionLost: true, subscriptionUnchecked } satisfies OfflineRefreshResult;
  }

  return { status: 'done', refreshed, failed, connectionLost: false, subscriptionUnchecked } satisfies OfflineRefreshResult;
});

function listTitles(titles: readonly string[]): string {
  const shown = titles.slice(0, REFRESH_FAILURES_LISTED);
  const hidden = titles.length - shown.length;
  return hidden > 0 ? `${shown.join(', ')} and ${hidden} more` : shown.join(', ');
}

export function describeOfflineRefresh(result: OfflineRefreshResult): {
  title: string;
  message: string;
} {
  if (result.status === 'offline') {
    return {
      title: "You're Offline",
      message: 'Connect to the internet to refresh. Your downloaded data has been kept.',
    };
  }

  const { refreshed, failed, connectionLost, subscriptionUnchecked } = result;
  if (failed.length === 0) {
    if (refreshed.length === 0) {
      return {
        title: 'Nothing to Refresh',
        message: "You haven't downloaded anything for offline use yet.",
      };
    }
    return { title: 'Refresh Complete', message: 'All downloaded data has been refreshed.' };
  }

  const lead = connectionLost ? 'The connection was lost. ' : '';
  const incomplete = `Couldn't refresh ${listTitles(failed)}. Some offline data may be incomplete.`;
  const title = refreshed.length === 0 ? 'Refresh Failed' : 'Refresh Incomplete';
  if (subscriptionUnchecked && !connectionLost) return { title, message: `${incomplete} ${SUBSCRIPTION_UNCHECKED_MESSAGE}` };
  const advice = refreshed.length === 0 ? ' Check your connection and available storage, then try again.' : '';
  return { title, message: `${lead}${incomplete}${advice}` };
}
