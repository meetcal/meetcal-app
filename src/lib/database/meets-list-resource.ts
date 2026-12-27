import * as Effect from 'effect/Effect';

import type { Meet } from '@/data/types/meet';
import { MeetCalApiTimeoutError } from '@/lib/api/meetcal-api';
import { meetsList } from '@/lib/api/meets-api';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { cachedMeets, meetsListSaved } from '@/lib/database/meets-list-cache';
import { withDownloadDates } from '@/lib/database/meet-downloads-registry';
import { observeDownloadDates } from '@/lib/database/pending-download-dates';
import { isOfflineError, networkRequired } from '@/lib/database/tagged-read';
import { bugsAsFailures, thrownError } from '@/lib/effects';
import { devLog } from '@/lib/logger';

const TIMEOUT_LOG_THROTTLE_MS = 30000;

let lastTimeoutLogAt = 0;

function logFailedRead(error: unknown): void {
  if (isOfflineError(error)) {
    devLog('Offline; keeping the cached meets list');
    return;
  }
  if (!(error instanceof MeetCalApiTimeoutError)) {
    console.error('Error reading the meets list:', error);
    return;
  }
  const now = Date.now();
  if (now - lastTimeoutLogAt < TIMEOUT_LOG_THROTTLE_MS) return;
  lastTimeoutLogAt = now;
  console.warn('The meets list timed out; using the cached one');
}

export const meetsListResource = createMutableResource<Meet[], []>({
  publicRead: true,
  getKey: () => 'meets-list',
  loadCached: () =>
    cachedMeets.pipe(Effect.map((meets) => (meets.length > 0 ? { data: meets, lastUpdatedAt: null } : null))),
  source: {
    kind: 'plain',
    fetch: () =>
      networkRequired.pipe(
        Effect.andThen(meetsList),
        Effect.tap((meets) => Effect.sync(() => observeDownloadDates(meets))),
        bugsAsFailures,
        Effect.tapError((failure) => Effect.sync(() => logFailedRead(thrownError(failure)))),
      ),
    persist: (meets) => withDownloadDates(meets, meetsListSaved(meets)),
  },
  isPublishable: (meets) => meets.length > 0,
  keepCached: (_cached, fresh) => fresh.length === 0,
});
