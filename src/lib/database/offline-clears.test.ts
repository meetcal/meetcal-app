import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Latch from 'effect/Latch';

import { promised } from '@/test-support/promising';
import { captureClearEpoch, isClearRunning, waitForClears, wasClearedSince, withHistoryClear, withMeetClear } from './offline-clears';

it('takes a clear epoch only when run and releases a failed clear without losing the error', async () => {
  const start = captureClearEpoch();
  const error = new Error('disk');
  const clear = withMeetClear('A', Effect.fail(error));
  expect(wasClearedSince('A', start)).toBe(false);
  await expect(promised(clear)).rejects.toBe(error);
  expect(wasClearedSince('A', start)).toBe(true);
  expect(wasClearedSince('B', start)).toBe(false);
  expect(isClearRunning('A')).toBe(false);
});

it('keeps a reader waiting through overlapping meet and history clears, including an interrupted writer', async () => {
  const first = Latch.makeUnsafe();
  const history = Latch.makeUnsafe();
  const last = Latch.makeUnsafe();
  const clearing = promised(withMeetClear('A', first.await));
  const read = jest.fn();
  const reader = promised(waitForClears('A').pipe(Effect.andThen(Effect.sync(read))));
  const all = promised(withHistoryClear(history.await));
  const ending = Effect.runFork(withMeetClear('A', last.await));
  const interrupting = promised(Fiber.interrupt(ending));
  try {
    first.openUnsafe();
    await clearing;
    expect(isClearRunning('B')).toBe(true);
    history.openUnsafe();
    await all;
    expect(isClearRunning('B')).toBe(false);
    expect(isClearRunning('A')).toBe(true);
    expect(read).not.toHaveBeenCalled();
  } finally {
    first.openUnsafe();
    history.openUnsafe();
    last.openUnsafe();
    await interrupting;
    await reader;
  }
  expect(isClearRunning('A')).toBe(false);
  expect(read).toHaveBeenCalledTimes(1);
});
