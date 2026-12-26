import type { Meet } from '@/data/types/meet';
import { MeetCalApiTimeoutError } from '@/lib/api/meetcal-api';
import { fetchApiMeets } from '@/lib/api/meets-api';
import { createMutableResource } from '@/lib/data/mutable-resource';
import { getCachedMeets, setCachedMeets } from '@/lib/database/meets-list-cache';
import { isOfflineError, requireNetwork } from '@/lib/database/tagged-read';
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
  loadCached: async () => {
    const meets = await getCachedMeets();
    return meets.length > 0 ? { data: meets, lastUpdatedAt: null } : null;
  },
  source: {
    kind: 'plain',
    fetch: async () => {
      try {
        await requireNetwork();
        return await fetchApiMeets();
      } catch (error) {
        logFailedRead(error);
        throw error;
      }
    },
    persist: setCachedMeets,
  },
  isPublishable: (meets) => meets.length > 0,
  keepCached: (_cached, fresh) => fresh.length === 0,
});
