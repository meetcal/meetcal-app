import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';

export type WriteChain = <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

export const createWriteChain = (): WriteChain => {
  let lastTurnEnded: Effect.Effect<void> = Effect.void;
  return (work) =>
    Effect.suspend(() => {
      const previousTurnEnded = lastTurnEnded;
      const turnEnded = Deferred.makeUnsafe<void>();
      lastTurnEnded = Deferred.await(turnEnded);
      return previousTurnEnded.pipe(Effect.andThen(work), Effect.ensuring(Deferred.succeed(turnEnded, undefined)));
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
