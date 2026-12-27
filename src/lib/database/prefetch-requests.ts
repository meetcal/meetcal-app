import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import type * as Latch from 'effect/Latch';

import { MeetName } from '@/data/types/meet';
import type { Flights } from '@/lib/data/flights';
import type { StorageFailed, StoredUnreadable } from '@/lib/device-storage';
import type { SubscriptionUnchecked } from '@/lib/subscription-unchecked';
import { registerInFlightPrefetchSettler, wasClearedSince, type ClearEpoch } from './offline-clears';

export class PrefetchIncomplete extends Data.TaggedError('PrefetchIncomplete')<{ message: string; refused?: boolean }> {}

export class PrefetchCancelledError extends Data.TaggedError('PrefetchCancelledError')<{ message: string }> {}

type CriticalPrefetch = { startedAt: ClearEpoch; rosterExpedited: Latch.Latch };

export const criticalPrefetchRequests: Flights<boolean, PrefetchIncomplete, CriticalPrefetch> = new Map();

type FullPrefetch = { startedAt: ClearEpoch; account: number };
type FullPrefetchFailure = PrefetchIncomplete | PrefetchCancelledError | StorageFailed | StoredUnreadable | SubscriptionUnchecked;

export const fullPrefetchRequests: Flights<void, FullPrefetchFailure, FullPrefetch> = new Map();

export type StillWanted = Effect.Effect<void, PrefetchCancelledError>;

export const unlessClearedSince = (meet: MeetName, startedAt: ClearEpoch): StillWanted =>
  Effect.suspend(() =>
    wasClearedSince(meet, startedAt)
      ? Effect.fail(new PrefetchCancelledError({ message: `Offline prefetch cancelled by a clear (${meet})` }))
      : Effect.void,
  );

export const isNotCancelled = <E>(failure: E): failure is Exclude<E, PrefetchCancelledError> => !(failure instanceof PrefetchCancelledError);

registerInFlightPrefetchSettler((meet) => {
  if (meet === null) {
    return Effect.forEach(Array.from(fullPrefetchRequests.values()), ({ fiber }) => Fiber.await(fiber), { discard: true });
  }
  const running = fullPrefetchRequests.get(meet);
  return running ? Fiber.await(running.fiber).pipe(Effect.asVoid) : Effect.void;
});

export function isMeetBeingOpened(meet: MeetName): boolean {
  return criticalPrefetchRequests.has(meet) || fullPrefetchRequests.has(meet);
}
