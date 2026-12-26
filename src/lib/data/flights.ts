import * as Effect from 'effect/Effect';
import type * as Result from 'effect/Result';

export type Flights<A, E> = Map<string, Promise<Result.Result<A, E>>>;

export const joined = <A, E>(flights: Flights<A, E>, key: string, read: Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.suspend(() => {
    const flight =
      flights.get(key) ??
      Effect.runPromise(Effect.result(read)).finally(() => {
        flights.delete(key);
      });
    flights.set(key, flight);
    return Effect.promise(() => flight).pipe(Effect.flatMap(Effect.fromResult));
  });
