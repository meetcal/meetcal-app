import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';

import { unblockedHtml } from '../../convex/scrapers/lib/browserless';
import { requestSignal } from '../../convex/lib/effects';
import { requested, retryable } from '../../convex/scrapers/lib/http';

const neverAnswers = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason instanceof Error ? signal.reason : new Error('cancelled'))));

function pageWhoseBodyStalls(timeoutMs: number) {
  const seen: { signal?: AbortSignal } = {};
  const read = Effect.scoped(
    Effect.gen(function* () {
      const signal = yield* requestSignal(timeoutMs);
      seen.signal = signal;
      yield* requested(async () => 'headers');
      return yield* requested(() => neverAnswers(signal));
    }),
  );
  return { read, seen };
}

beforeEach(() => jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] }));
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('fails a read whose body stalls with a timeout that is tried again', async () => {
  const { read } = pageWhoseBodyStalls(1_000);
  const failure = Effect.runPromise(Effect.flip(read));
  await jest.advanceTimersByTimeAsync(1_000);
  expect(await failure).toMatchObject({ _tag: 'RequestFailed', message: 'The operation was aborted due to timeout' });
  expect(retryable(await failure)).toBe(true);
});

it('aborts a timed-out request once, because a second abort ends a function in the Convex runtime', async () => {
  const abort = jest.spyOn(AbortController.prototype, 'abort');
  const failure = Effect.runPromise(Effect.flip(pageWhoseBodyStalls(1_000).read));
  await jest.advanceTimersByTimeAsync(1_000);
  await failure;
  expect(abort).toHaveBeenCalledTimes(1);
});

it('cancels the request when the job stops while the body is arriving', async () => {
  const { read, seen } = pageWhoseBodyStalls(60_000);
  const job = Effect.runFork(read);
  await jest.advanceTimersByTimeAsync(10);
  expect(seen.signal?.aborted).toBe(false);
  await Effect.runPromise(Fiber.interrupt(job));
  expect(seen.signal?.aborted).toBe(true);
});

it('leaves no timer behind once the read is answered', async () => {
  await Effect.runPromise(Effect.scoped(Effect.andThen(requestSignal(60_000), requested(async () => 'page'))));
  expect(jest.getTimerCount()).toBe(0);
});

it('gives up on a Browserless page that stalls past its timeout', async () => {
  const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => (init?.signal ? neverAnswers(init.signal) : Promise.resolve(Response.json({ content: 'page' }))));
  const failure = Effect.runPromise(Effect.flip(unblockedHtml('https://iwf.sport/records', 'browserless-test-token', 1_000)));
  await jest.advanceTimersByTimeAsync(1_000);
  expect(await failure).toMatchObject({ _tag: 'RequestFailed', message: 'The operation was aborted due to timeout' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
