import * as Effect from 'effect/Effect';
import * as Latch from 'effect/Latch';
import * as Scheduler from 'effect/Scheduler';

import { promised } from '@/test-support/promising';
import { flushPromises } from '@/test-support/async';
import { joined, type Flights } from './flights';

it.each([4, 5, 6, 7, 8])('shares a request when the scheduler yields every %i operations', async (budget) => {
  const flights: Flights<number, never> = new Map();
  const answer = Latch.makeUnsafe();
  let calls = 0;
  const read = Effect.sync(() => ++calls).pipe(Effect.flatMap((value) => answer.await.pipe(Effect.as(value))));
  const request = joined(flights, 'meet', read).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, budget));
  const results = Promise.all([promised(request), promised(request)]);
  await flushPromises();
  answer.openUnsafe();
  await expect(results).resolves.toEqual([1, 1]);
  expect(calls).toBe(1);
  expect(flights.size).toBe(0);
});

it('registers the request before starting a read that can synchronously trigger another caller', async () => {
  const flights: Flights<number, never> = new Map();
  let nested: Promise<number> | undefined;
  const read = Effect.sync(() => {
    nested = promised(joined(flights, 'meet', Effect.succeed(2)));
    return 1;
  });
  await expect(promised(joined(flights, 'meet', read))).resolves.toBe(1);
  await expect(nested).resolves.toBe(1);
  expect(flights.size).toBe(0);
});
