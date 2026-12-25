import * as Effect from 'effect/Effect';
import type * as Result from 'effect/Result';

export type WriteChain = <T>(task: () => Promise<T>) => Promise<T>;

export function createWriteChain(): WriteChain {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.catch(() => undefined).then(task);
    tail = run;
    return run;
  };
}

export type KeyedWriteChain = <T>(key: string, task: () => Promise<T>) => Promise<T>;

export function createKeyedWriteChain(): KeyedWriteChain {
  const tails = new Map<string, Promise<unknown>>();
  return <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const previous = tails.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    tails.set(key, run);
    const settle = () => {
      if (tails.get(key) === run) tails.delete(key);
    };
    run.then(settle, settle);
    return run;
  };
}

export const inTurn = <A, E>(
  enqueue: (task: () => Promise<Result.Result<A, E>>) => Promise<Result.Result<A, E>>,
  work: Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.promise(() => enqueue(() => Effect.runPromise(Effect.result(work)))).pipe(Effect.flatMap(Effect.fromResult));
