import * as Effect from 'effect/Effect';

export const mockedServerClock = (getTrustedNow: () => Date | null, awaited: () => Promise<unknown> = async () => null) => ({
  getTrustedNow,
  awaitServerClock: () => Effect.promise(awaited),
});
