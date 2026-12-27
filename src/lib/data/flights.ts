import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';

export type Flights<A, E, Details = undefined> = Map<string, { fiber: Fiber.Fiber<A, E>; details: Details }>;

export const flightStarted = <A, E, Details, B extends A>(
  flights: Flights<A, E, Details>,
  key: string,
  read: Effect.Effect<B, E>,
  details: Details,
): Effect.Effect<B, E> =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkDetach(read, { startImmediately: true });
    flights.set(key, { fiber, details });
    fiber.addObserver(() => {
      if (flights.get(key)?.fiber === fiber) flights.delete(key);
    });
    return yield* Fiber.join(fiber);
  });

export const joined = <A, E>(flights: Flights<A, E>, key: string, read: Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.suspend(() => {
    const running = flights.get(key);
    return running ? Fiber.join(running.fiber) : flightStarted(flights, key, read, undefined);
  });
