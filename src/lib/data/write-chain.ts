import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';

import { microtaskPassed } from '@/lib/effects';

export type WriteChain = <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

export const createWriteChain = (): WriteChain => {
  let lastTurnEnded: Effect.Effect<void> = Effect.void;
  return (work) =>
    Effect.suspend(() => {
      const previousTurnEnded = lastTurnEnded;
      const turnEnded = Deferred.makeUnsafe<void>();
      lastTurnEnded = Deferred.await(turnEnded);
      const nextTurnStarted = microtaskPassed.pipe(Effect.andThen(Deferred.succeed(turnEnded, undefined)));
      return previousTurnEnded.pipe(Effect.andThen(work), Effect.ensuring(Effect.forkDetach(nextTurnStarted, { startImmediately: true })));
    });
};

export const createKeyedWriteChain = () => {
  const chains = new Map<string, WriteChain>();
  return (key: string): WriteChain => {
    const chain = chains.get(key) ?? createWriteChain();
    chains.set(key, chain);
    return chain;
  };
};

export const inTurn = <A, E, R>(chain: WriteChain, work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.forkDetach(chain(work), { startImmediately: true }).pipe(Effect.flatMap(Fiber.join));
