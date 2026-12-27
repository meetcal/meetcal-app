import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Latch from 'effect/Latch';

import { makeMeet } from '@/test-support/meets';
import { latestListedEnd, observeDownloadDates, trackingDownloadDates } from './pending-download-dates';

it('retains a date through overlapping downloads and forgets it when the last one exits', async () => {
  const meet = makeMeet('Shared');
  const ready = Latch.makeUnsafe();
  const running = Effect.runFork(Effect.scoped(Effect.gen(function* () {
    yield* trackingDownloadDates([meet.name]);
    ready.openUnsafe();
    yield* Effect.never;
  })));
  try {
    await Effect.runPromise(ready.await);
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      yield* trackingDownloadDates([meet.name]);
      observeDownloadDates([meet, makeMeet('Unrelated')]);
    })));
    expect(latestListedEnd(meet.name, null)).toBe(meet.dates.end);
    expect(latestListedEnd('Unrelated', null)).toBeUndefined();
    observeDownloadDates([{ ...meet, dates: { ...meet.dates, end: '' } }]);
    observeDownloadDates([makeMeet('Other')]);
    expect(latestListedEnd(meet.name, null)).toBe('');
  } finally {
    await Effect.runPromise(Fiber.interrupt(running));
  }
  expect(latestListedEnd(meet.name, null)).toBeUndefined();
});
