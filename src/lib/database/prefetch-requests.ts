import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import type * as Latch from 'effect/Latch';

import { MeetName } from '@/data/types/meet';
import { registerInFlightPrefetchSettler, wasClearedSince, type ClearEpoch } from './offline-clears';

export type CriticalPrefetchRequest = { promise: Promise<boolean>; startedAt: ClearEpoch; rosterExpedited: Latch.Latch };

export const criticalPrefetchRequests = new Map<MeetName, CriticalPrefetchRequest>();

export type FullPrefetchRequest = { promise: Promise<void>; startedAt: ClearEpoch; account: number };

export const fullPrefetchRequests = new Map<MeetName, FullPrefetchRequest>();

export class PrefetchCancelledError extends Data.TaggedError('PrefetchCancelledError')<{ message: string }> {}

export type StillWanted = Effect.Effect<void, PrefetchCancelledError>;

export const unlessClearedSince = (meet: MeetName, startedAt: ClearEpoch): StillWanted =>
  Effect.suspend(() =>
    wasClearedSince(meet, startedAt)
      ? Effect.fail(new PrefetchCancelledError({ message: `Offline prefetch cancelled by a clear (${meet})` }))
      : Effect.void,
  );

export const isNotCancelled = <E>(failure: E): failure is Exclude<E, PrefetchCancelledError> => !(failure instanceof PrefetchCancelledError);

registerInFlightPrefetchSettler(async (meet) => {
  const requests =
    meet === null
      ? Array.from(fullPrefetchRequests.values())
      : [fullPrefetchRequests.get(meet as MeetName)];
  await Promise.all(requests.map((request) => request?.promise.catch(() => undefined)));
});

export function isMeetBeingOpened(meet: MeetName): boolean {
  return criticalPrefetchRequests.has(meet) || fullPrefetchRequests.has(meet);
}
