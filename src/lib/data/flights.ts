import type * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';

export type Flight<A, E, Details> = { result: Effect.Effect<A, E>; details: Details };

export type Flights<A, E, Details = undefined> = Map<string, Flight<A, E, Details>>;

export const startFlight = <A, E, Details, B extends A>(
  context: Context.Context<never>,
  flights: Flights<A, E, Details>,
  key: string,
  read: Effect.Effect<B, E>,
  details: Details,
): Effect.Effect<B, E> => {
  const settled = Deferred.makeUnsafe<B, E>();
  const flight = { result: Deferred.await(settled), details };
  flights.set(key, flight);
  Effect.runForkWith(context)(read).addObserver((exit) => {
    if (flights.get(key) === flight) flights.delete(key);
    Deferred.doneUnsafe(settled, exit);
  });
  return flight.result;
};

export const joined = <A, E>(flights: Flights<A, E>, key: string, read: Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.withFiber(({ context }) => flights.get(key)?.result ?? startFlight(context, flights, key, read, undefined));
