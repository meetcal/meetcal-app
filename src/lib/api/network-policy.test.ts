import * as Effect from 'effect/Effect';

import { attempting } from '@/lib/effects';
import { deferred } from '@/test-support/async';
import {
  beforeSilence,
  isRetryableReadFailure,
  READ_MAX_ATTEMPTS,
  READ_RETRY_MAX_DELAY_MS,
  readRetryDelayMs,
  withReadRetries as readRetries,
  type ReadFailureFacts,
} from './network-policy';

type Options = { classify: () => ReadFailureFacts; isOnline: () => Promise<boolean>; wait: (ms: number) => Promise<void>; random?: () => number };

const withReadRetries = (run: () => Promise<unknown>, { wait, isOnline, ...options }: Options): Promise<unknown> =>
  Effect.runPromise(readRetries(Effect.tryPromise({ try: run, catch: (error) => error }), {
    ...options,
    isOnline: attempting(isOnline),
    wait: (ms) => Effect.promise(() => wait(ms)),
  }));

describe('beforeSilence', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function transfer() {
    const answer = deferred<string>();
    const cancelled = jest.fn();
    let touch = () => {};
    const pending = Effect.runPromise(
      Effect.flip(
        beforeSilence(1000, Effect.fail('silent' as const), (touched) => {
          touch = touched;
          return Effect.promise(() => answer.promise).pipe(Effect.onInterrupt(() => Effect.sync(cancelled)));
        }).pipe(Effect.flatMap((value) => Effect.fail(value))),
      ),
    );
    return { answer, cancelled, pending, touch: () => touch() };
  }

  it('lets work run on while progress keeps arriving, then cancels it at the first silence', async () => {
    const { cancelled, pending, touch } = transfer();
    for (let second = 0; second < 60; second += 1) {
      await jest.advanceTimersByTimeAsync(900);
      touch();
    }
    await jest.advanceTimersByTimeAsync(999);
    expect(cancelled).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toBe('silent');
    expect(cancelled).toHaveBeenCalledTimes(1);
  });

  it('starts no timer for progress that arrives after the answer or after the silence', async () => {
    const answered = transfer();
    answered.answer.resolve('done');
    await expect(answered.pending).resolves.toBe('done');
    answered.touch();
    expect(jest.getTimerCount()).toBe(0);

    const silent = transfer();
    await jest.advanceTimersByTimeAsync(1000);
    await expect(silent.pending).resolves.toBe('silent');
    silent.touch();
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('readRetryDelayMs', () => {
  it('grows with each failed attempt and stays inside the cap', () => {
    expect(readRetryDelayMs(1, () => 1)).toBe(1000);
    expect(readRetryDelayMs(2, () => 1)).toBe(2000);
    expect(readRetryDelayMs(3, () => 1)).toBe(4000);
    expect(readRetryDelayMs(9, () => 1)).toBe(READ_RETRY_MAX_DELAY_MS);
    expect(readRetryDelayMs(1, () => 0)).toBe(500);
  });

  it('never leaves [0, READ_RETRY_MAX_DELAY_MS] for any random value', () => {
    for (const random of [0, 0.25, 0.5, 0.999, 1, -1, 2]) {
      for (let attempt = -1; attempt < 12; attempt += 1) {
        const delay = readRetryDelayMs(attempt, () => random);
        expect(delay).toBeGreaterThanOrEqual(0);
        expect(delay).toBeLessThanOrEqual(READ_RETRY_MAX_DELAY_MS);
      }
    }
  });
});

describe('isRetryableReadFailure', () => {
  it.each([
    [{ status: null, timedOut: true }, true],
    [{ status: null, timedOut: false }, true],
    [{ status: 408, timedOut: false }, true],
    [{ status: 429, timedOut: false }, true],
    [{ status: 503, timedOut: false }, true],
    [{ status: 400, timedOut: false }, false],
    [{ status: 401, timedOut: false }, false],
    [{ status: 500, timedOut: false }, false],
  ])('%j -> %s', (facts, expected) => {
    expect(isRetryableReadFailure(facts)).toBe(expected);
  });
});

describe('withReadRetries', () => {
  const networkDown = { status: null, timedOut: false };
  const noWait = () => Promise.resolve();

  it('retries a network failure and answers with the first success', async () => {
    const run = jest.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce('rows');
    const wait = jest.fn(noWait);
    await expect(
      withReadRetries(run, { classify: () => networkDown, isOnline: async () => true, wait, random: () => 1 }),
    ).resolves.toBe('rows');
    expect(run).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledWith(1000);
  });

  it(`gives up after ${READ_MAX_ATTEMPTS} attempts with the last failure`, async () => {
    const failures = [new Error('one'), new Error('two'), new Error('three')];
    const run = jest.fn(async () => {
      throw failures.shift();
    });
    await expect(
      withReadRetries(run, { classify: () => networkDown, isOnline: async () => true, wait: noWait }),
    ).rejects.toThrow('three');
    expect(run).toHaveBeenCalledTimes(READ_MAX_ATTEMPTS);
  });

  it('fails at once while the device is offline, after the wait', async () => {
    const online = [true, false];
    const droppedRun = jest.fn().mockRejectedValue(new Error('dropped'));
    await expect(
      withReadRetries(droppedRun, {
        classify: () => networkDown,
        isOnline: async () => online.shift() ?? false,
        wait: noWait,
      }),
    ).rejects.toThrow('dropped');
    expect(droppedRun).toHaveBeenCalledTimes(1);
  });

  it('keeps retrying when the network check itself fails', async () => {
    const run = jest.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce('rows');
    await expect(
      withReadRetries(run, {
        classify: () => networkDown,
        isOnline: () => Promise.reject(new Error('netinfo')),
        wait: noWait,
      }),
    ).resolves.toBe('rows');
  });
});
