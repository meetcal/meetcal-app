import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import type { TaggedAnswer } from '@/lib/api/revalidated-reads';
import type { ResourceCacheEntry, TaggedFresh } from '@/lib/data/mutable-resource';
import { isNetworkAvailable } from '@/lib/networkUtils';
import type { OfflineCacheEntry } from './offline-cache';

class OfflineError extends Data.TaggedError('OfflineError')<{ message: string }> {}

export function isOfflineError(error: unknown): boolean {
  return error instanceof OfflineError;
}

export const networkRequired = Effect.promise(isNetworkAvailable).pipe(
  Effect.flatMap((isAvailable) => (isAvailable ? Effect.void : Effect.fail(new OfflineError({ message: 'Offline' })))),
);

const mapTagged = <R, T>(answer: TaggedAnswer<R>, map: (value: R) => T): TaggedFresh<T> =>
  answer.status === 'unchanged' ? { status: 'unchanged' } : { status: 'fresh', data: map(answer.value), tag: answer.tag };

export const taggedRead = <R, T, E>(read: Effect.Effect<TaggedAnswer<R>, E>, map: (value: R) => T) =>
  read.pipe(Effect.map((answer) => mapTagged(answer, map)));

export const taggedReadOnline = <R, T, E>(read: Effect.Effect<TaggedAnswer<R>, E>, map: (value: R) => T) =>
  networkRequired.pipe(Effect.andThen(taggedRead(read, map)));

class AnsweredUnchanged extends Data.TaggedError('AnsweredUnchanged')<{ message: string }> {}

export const untagged = <T, E>(fresh: Effect.Effect<TaggedFresh<T>, E>, label: string) =>
  fresh.pipe(
    Effect.flatMap((answer) =>
      answer.status === 'unchanged'
        ? Effect.fail(new AnsweredUnchanged({ message: `${label} answered unchanged to a read that held no tag` }))
        : Effect.succeed(answer.data),
    ),
  );

export class NothingDownloaded extends Data.TaggedError('NothingDownloaded')<{ message: string }> {}

export function resourceEntry<T>(stored: OfflineCacheEntry<T> | null): ResourceCacheEntry<T> | null {
  if (!stored) return null;
  const entry = { data: stored.data, lastUpdatedAt: stored.lastSynced };
  return stored.tag ? { ...entry, tag: stored.tag } : entry;
}

type StoredRead<T, E> = Effect.Effect<ResourceCacheEntry<T> | null, E>;

export const newestOffline = <T, E1, E2>(downloadedRead: StoredRead<T, E1>, browsedRead: StoredRead<T, E2>) =>
  Effect.all([downloadedRead, browsedRead], { concurrency: 'unbounded' }).pipe(
    Effect.map(([downloaded, browsed]) => {
      if (!downloaded || !browsed) return downloaded ?? browsed;
      return (browsed.lastUpdatedAt ?? 0) > (downloaded.lastUpdatedAt ?? 0) ? browsed : downloaded;
    }),
  );
