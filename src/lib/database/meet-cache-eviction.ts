import * as Effect from 'effect/Effect';

import { isRecord } from '@/lib/is-record';
import { MeetName } from '@/data/types/meet';
import { meetDataCleared } from '@/lib/database/meet-data-clears';
import { readableDownloadedMeetIds } from '@/lib/database/meet-downloads-registry';
import { MEETS_LIST_CACHE_KEY } from './meets-list-cache';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { decoding, logged, loggedAs, removeStored, storedText, storeJson } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { packageEtagCleared } from './package-etags';
import { fullPrefetchRequests, isMeetBeingOpened } from './prefetch-requests';

const MAX_CACHED_MEETS = 3;

const MEET_CACHE_KEY = '@meet_cache_info';

interface MeetInfo {
  lastAccessed: number;
  size: number;
}

interface CacheInfo {
  totalSize: number;
  meets: { [key: string]: MeetInfo };
}

const cacheInfoWrites = createWriteChain();

export function clearCachedMeetsList(): Promise<void> {
  return promised(
    inTurn(cacheInfoWrites, removeStored(MEETS_LIST_CACHE_KEY, MEET_CACHE_KEY)).pipe(
      Effect.catch(logged('Error clearing cached meets list:')),
    ),
  );
}

const isSizeOrTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function parseCacheInfo(payload: string): CacheInfo {
  const parsed: unknown = JSON.parse(payload);
  const meets: Record<string, MeetInfo> = {};
  let totalSize = 0;
  if (!isRecord(parsed) || !isRecord(parsed.meets)) return { totalSize, meets };
  for (const [name, entry] of Object.entries(parsed.meets)) {
    if (!isRecord(entry) || !isSizeOrTime(entry.lastAccessed) || !isSizeOrTime(entry.size)) continue;
    Object.defineProperty(meets, name, {
      value: { lastAccessed: entry.lastAccessed, size: entry.size },
      enumerable: true, configurable: true, writable: true,
    });
    totalSize += entry.size;
  }
  return { totalSize, meets };
}

const readableCacheInfo = storedText(MEET_CACHE_KEY).pipe(
  Effect.flatMap((payload) => decoding((): CacheInfo => (payload ? parseCacheInfo(payload) : { totalSize: 0, meets: {} }))),
);

const cacheInfo = readableCacheInfo.pipe(
  Effect.catchTag('StoredUnreadable', (failure) => loggedAs<CacheInfo>({ totalSize: 0, meets: {} }, 'Error getting cache info:')(failure)),
);

const cacheInfoMutated = Effect.fnUntraced(function* (mutate: (info: CacheInfo) => void) {
  const info = yield* cacheInfo;
  mutate(info);
  yield* storeJson(MEET_CACHE_KEY, info);
});

const cacheInfoUpdated = (mutate: (info: CacheInfo) => void) =>
  inTurn(cacheInfoWrites, cacheInfoMutated(mutate)).pipe(Effect.catch(logged('Error saving cache info:')));

export const meetAccessTouched = (meet: MeetName) =>
  cacheInfoUpdated((info) => {
    info.meets[meet] = {
      lastAccessed: Date.now(),
      size: info.meets[meet]?.size ?? 0,
    };
  });

export function touchMeetAccess(meet: MeetName): Promise<void> {
  return promised(meetAccessTouched(meet));
}

const evictedUnlessUsed = Effect.fnUntraced(function* (meet: MeetName, snapshot: MeetInfo) {
  const latest = (yield* readableCacheInfo).meets[meet];
  if (latest && latest.lastAccessed !== snapshot.lastAccessed) return false;
  if (isMeetBeingOpened(meet)) return false;
  yield* packageEtagCleared(meet);
  if (isMeetBeingOpened(meet)) return false;
  yield* meetDataCleared(meet);
  return true;
});

const oldMeetDataEvicted = Effect.fnUntraced(function* (info: CacheInfo, explicitlyDownloaded: ReadonlySet<string>) {
  const meets = Object.entries(info.meets) as [MeetName, MeetInfo][];
  meets.sort(([, a], [, b]) => b.lastAccessed - a.lastAccessed);

  let implicitKept = 0;
  const evicted: { meet: MeetName; lastAccessed: number }[] = [];
  for (const [meet, snapshot] of meets) {
    if (explicitlyDownloaded.has(meet) || fullPrefetchRequests.has(meet)) continue;
    implicitKept += 1;
    if (implicitKept <= MAX_CACHED_MEETS) continue;
    const isEvicted = yield* evictedUnlessUsed(meet, snapshot).pipe(
      Effect.catch(loggedAs(false, `Could not evict ${meet}; it is tried again after the next download:`, 'warn')),
    );
    if (isEvicted) evicted.push({ meet, lastAccessed: snapshot.lastAccessed });
  }

  if (evicted.length === 0) return;
  yield* cacheInfoUpdated((current) => {
    for (const { meet, lastAccessed } of evicted) {
      const latest = current.meets[meet];
      if (latest && latest.lastAccessed !== lastAccessed) continue;
      delete current.meets[meet];
    }
  });
});

export const oldMeetDataCleanedUp = Effect.gen(function* () {
  return [yield* cacheInfo, yield* readableDownloadedMeetIds] as const;
}).pipe(
  Effect.catch(loggedAs(null, 'Could not read which meets are cached or downloaded; evicting none:', 'warn')),
  Effect.flatMap((read) => (read ? oldMeetDataEvicted(...read) : Effect.void)),
);

export function cleanupOldMeetData(): Promise<void> {
  return promised(oldMeetDataCleanedUp);
}
