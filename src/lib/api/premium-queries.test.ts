import * as Effect from 'effect/Effect';

import { PREMIUM_FUNCTIONS } from '../../../convex/lib/access';
import {
  ACCESS_PASS_MIN_HOLD_MS,
  ACCESS_PASS_READY_TIMEOUT_MS,
  ACCESS_PASS_RESTORE_TIMEOUT_MS,
  ACCESS_PASS_RETRY_AFTER_MS,
  ACCESS_PASS_LAST_WAIT_MS,
  ACCESS_PASS_TIMEOUT_MS,
  accessPass,
  PREMIUM_QUERY_FUNCTIONS,
  resetAccessPassSourceForTests,
  isPremiumCall,
} from './premium-queries';
import { SubscriptionUnchecked } from '@/lib/subscription-unchecked';
import { passForRead } from '@/test-support/subscriber';
import { flushPromises } from '@/test-support/async';
import { setAccessPassSource } from '@/test-support/promised-pass';

const NOW = Date.UTC(2026, 9, 13, 12);
const pass = (value: string, rotatesAt = NOW + 60_000) => ({ pass: value, rotatesAt });

beforeEach(() => jest.useFakeTimers({ now: NOW }));
afterEach(() => {
  setAccessPassSource(null);
  jest.useRealTimers();
});

describe('premium queries', () => {
  it('are exactly the ones the server gates', () => {
    expect([...PREMIUM_QUERY_FUNCTIONS].sort()).toEqual([...PREMIUM_FUNCTIONS].sort());
  });

  it('include a search only when it asks for results', () => {
    expect(isPremiumCall('results:byNames')).toBe(true);
    expect(isPremiumCall('meets:schedule')).toBe(false);
    expect(isPremiumCall('results:search', { query: 'Ada' })).toBe(false);
    expect(isPremiumCall('results:search', { query: 'Ada', startDate: '2026-01-01', endDate: '2026-12-31' })).toBe(true);
  });
});

describe('a read that gets no pass', () => {
  const missing = () => Effect.runPromise(Effect.flip(accessPass()));

  it('says whether the reader was refused, could not be checked or got no answer', async () => {
    setAccessPassSource(null);
    await expect(missing()).resolves.toMatchObject({ _tag: 'PassMissing', problem: 'refused' });
    setAccessPassSource(async () => null);
    await expect(missing()).resolves.toMatchObject({ problem: 'refused' });
    setAccessPassSource(async () => {
      throw new SubscriptionUnchecked();
    });
    await expect(missing()).resolves.toMatchObject({ problem: 'unchecked' });
    setAccessPassSource(async () => {
      throw new Error('Network request failed');
    });
    await expect(missing()).resolves.toMatchObject({ problem: 'unreachable' });
  });
});

describe('accessPass', () => {
  it('fetches the pass once for every read until it rotates, then fetches the next', async () => {
    const rotatesAt = NOW + 2 * ACCESS_PASS_MIN_HOLD_MS;
    const source = jest.fn().mockResolvedValueOnce(pass('p1', rotatesAt)).mockResolvedValueOnce(pass('p2', rotatesAt + 60_000));
    setAccessPassSource(source);
    await expect(Promise.all([passForRead(), passForRead()])).resolves.toEqual(['p1', 'p1']);
    await expect(passForRead()).resolves.toBe('p1');
    expect(source).toHaveBeenCalledTimes(1);
    jest.setSystemTime(rotatesAt);
    await expect(passForRead()).resolves.toBe('p2');
    expect(source).toHaveBeenCalledTimes(2);
  });

  it('holds a pass a few minutes even when its rotation time has passed (a clock ahead, a late rotation)', async () => {
    const source = jest.fn(async () => pass('p1', NOW - 1000));
    setAccessPassSource(source);
    for (let i = 0; i < 5; i++) await expect(passForRead()).resolves.toBe('p1');
    expect(source).toHaveBeenCalledTimes(1);
    jest.setSystemTime(NOW + ACCESS_PASS_MIN_HOLD_MS);
    await passForRead();
    expect(source).toHaveBeenCalledTimes(2);
  });

  it('fetches a new pass for a refused one, unless another read already replaced it', async () => {
    const source = jest.fn().mockResolvedValueOnce(pass('p1')).mockResolvedValueOnce(pass('p2'));
    setAccessPassSource(source);
    await passForRead();
    await expect(passForRead({ refused: 'p1', retry: true })).resolves.toBe('p2');
    await expect(passForRead({ refused: 'p1', retry: true })).resolves.toBe('p2');
    expect(source).toHaveBeenCalledTimes(2);
  });

  it('keeps using a rotated pass, still accepted for a day, while a new one cannot be had', async () => {
    const source = jest.fn().mockResolvedValueOnce(pass('p1')).mockResolvedValueOnce(null);
    setAccessPassSource(source);
    await passForRead();
    jest.setSystemTime(NOW + ACCESS_PASS_MIN_HOLD_MS);
    await expect(passForRead()).resolves.toBe('p1');
  });

  it('goes on using a rotated pass while it waits to ask again, and asks at once for a refused one', async () => {
    const source = jest.fn().mockResolvedValueOnce(pass('p1')).mockResolvedValueOnce(null).mockResolvedValueOnce(pass('p2'));
    setAccessPassSource(source);
    await passForRead();
    jest.setSystemTime(NOW + ACCESS_PASS_MIN_HOLD_MS);
    await passForRead();
    await expect(passForRead()).resolves.toBe('p1');
    expect(source).toHaveBeenCalledTimes(2);
    await expect(passForRead({ refused: 'p1', retry: true })).resolves.toBe('p2');
  });

  it('gives a refused read its own full wait for a new pass, counted from the refusal', async () => {
    const source = jest.fn().mockResolvedValueOnce(pass('p1')).mockImplementation(() => new Promise(() => {}));
    setAccessPassSource(source);
    await passForRead();
    let settled = false;
    const first = passForRead({ refused: 'p1', retry: true });
    await jest.advanceTimersByTimeAsync(ACCESS_PASS_LAST_WAIT_MS - 1000);
    const second = passForRead({ refused: 'p1', retry: true }).finally(() => (settled = true));
    await jest.advanceTimersByTimeAsync(1000);
    await expect(first).resolves.toBeUndefined();
    await jest.advanceTimersByTimeAsync(ACCESS_PASS_LAST_WAIT_MS - 1001);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await expect(second).resolves.toBeUndefined();
  });

  it('keeps a pass that arrives after the reads stopped waiting for it', async () => {
    let resolve!: (value: { pass: string; rotatesAt: number }) => void;
    const source = jest.fn(() => new Promise<{ pass: string; rotatesAt: number }>((r) => (resolve = r)));
    setAccessPassSource(source);
    const first = passForRead();
    jest.advanceTimersByTime(ACCESS_PASS_TIMEOUT_MS);
    await expect(first).resolves.toBeUndefined();
    await expect(passForRead()).resolves.toBeUndefined();
    resolve(pass('late'));
    await flushPromises();
    await expect(passForRead()).resolves.toBe('late');
    expect(source).toHaveBeenCalledTimes(1);
  });

  it('gives reads no pass when there is none, and does not ask again for a while', async () => {
    const source = jest.fn(async () => null);
    setAccessPassSource(source);
    await expect(passForRead()).resolves.toBeUndefined();
    await expect(passForRead()).resolves.toBeUndefined();
    expect(source).toHaveBeenCalledTimes(1);
    jest.setSystemTime(NOW + ACCESS_PASS_RETRY_AFTER_MS);
    await passForRead();
    expect(source).toHaveBeenCalledTimes(2);
  });

  it("drops a pass fetched for a previous user", async () => {
    let resolve!: (value: { pass: string; rotatesAt: number }) => void;
    setAccessPassSource(() => new Promise((r) => (resolve = r)));
    const stale = passForRead();
    setAccessPassSource(async () => pass('theirs'));
    resolve(pass('mine'));
    await expect(stale).resolves.toBeUndefined();
    await expect(passForRead()).resolves.toBe('theirs');
  });
});

describe('a source that is not ready yet (Clerk loading)', () => {
  it('does not count the wait for readiness against the pass fetch', async () => {
    let ready!: () => void;
    const source = jest.fn(() => new Promise<{ pass: string; rotatesAt: number }>((resolve) => setTimeout(() => resolve(pass('p1')), 500)));
    setAccessPassSource(source, new Promise<void>((resolve) => (ready = resolve)));
    const read = passForRead();
    jest.advanceTimersByTime(2800);
    await flushPromises();
    expect(source).not.toHaveBeenCalled();
    ready();
    await flushPromises();
    expect(source).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(500);
    await expect(read).resolves.toBe('p1');
  });

  it('goes without a pass when the source is not ready in time, and fetches nothing', async () => {
    const source = jest.fn(async () => pass('p1'));
    setAccessPassSource(source, new Promise<void>(() => {}));
    const read = passForRead();
    jest.advanceTimersByTime(ACCESS_PASS_READY_TIMEOUT_MS);
    await expect(read).resolves.toBeUndefined();
    expect(source).not.toHaveBeenCalled();
  });

  it('gives a refused read a fresh wait on a fetch still running', async () => {
    let resolve!: (value: { pass: string; rotatesAt: number }) => void;
    setAccessPassSource(() => new Promise((r) => (resolve = r)));
    const first = passForRead();
    jest.advanceTimersByTime(ACCESS_PASS_TIMEOUT_MS);
    await expect(first).resolves.toBeUndefined();
    const retry = passForRead({ retry: true });
    await flushPromises();
    resolve(pass('late'));
    await expect(retry).resolves.toBe('late');
  });
});

describe('a stored pass', () => {
  function memoryStore(initial: { pass: string; rotatesAt: number } | null) {
    let value = initial;
    return {
      read: jest.fn(async () => value),
      write: jest.fn(async (next: { pass: string; rotatesAt: number }) => {
        value = next;
      }),
      forget: jest.fn(async () => {
        value = null;
      }),
      current: () => value,
    };
  }

  it('is used until it rotates and stores the pass fetched after it', async () => {
    const store = memoryStore(pass('kept', NOW + 60_000));
    const source = jest.fn(async () => pass('fresh', NOW + 10 * 60_000));
    setAccessPassSource(source, undefined, store);
    await expect(passForRead()).resolves.toBe('kept');
    expect(source).not.toHaveBeenCalled();
    jest.setSystemTime(NOW + 60_000);
    await expect(passForRead()).resolves.toBe('fresh');
    await Promise.resolve();
    expect(store.current()).toEqual(pass('fresh', NOW + 10 * 60_000));
  });

  it('answers a read that was already waiting for the subscription, without waiting for Clerk', async () => {
    resetAccessPassSourceForTests();
    const source = jest.fn(async () => pass('fresh'));
    const read = passForRead();
    await flushPromises();
    setAccessPassSource(source, new Promise<void>(() => {}), memoryStore(pass('kept', NOW + 60_000)));
    await flushPromises();
    await expect(read).resolves.toBe('kept');
    expect(source).not.toHaveBeenCalled();
  });

  it('is forgotten when the server refuses it', async () => {
    const store = memoryStore(pass('kept', NOW + 60_000));
    setAccessPassSource(async () => pass('fresh'), undefined, store);
    await expect(passForRead()).resolves.toBe('kept');
    await expect(passForRead({ refused: 'kept', retry: true })).resolves.toBe('fresh');
    expect(store.forget).toHaveBeenCalled();
  });

  it('that cannot be read, stored or forgotten is only logged, and reads go on', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const locked = new Error('keychain locked');
    const fail = jest.fn(async () => {
      throw locked;
    });
    const source = jest.fn().mockResolvedValueOnce(pass('first')).mockResolvedValueOnce(pass('second'));
    setAccessPassSource(source, undefined, { read: fail, write: fail, forget: fail });
    await expect(passForRead()).resolves.toBe('first');
    await expect(passForRead({ refused: 'first', retry: true })).resolves.toBe('second');
    await flushPromises();
    expect(fail).toHaveBeenCalledTimes(4);
    expect(warn.mock.calls).toEqual(Array.from({ length: 3 }, () => ['[access-pass] Could not update the stored pass', locked]));
    warn.mockRestore();
  });

  it('is not waited on longer than the restore timeout', async () => {
    const store = {
      read: () => new Promise<null>(() => {}),
      write: jest.fn(async () => {}),
      forget: jest.fn(async () => {}),
    };
    setAccessPassSource(async () => pass('fresh'), undefined, store);
    const pending = passForRead();
    await jest.advanceTimersByTimeAsync(ACCESS_PASS_RESTORE_TIMEOUT_MS);
    await expect(pending).resolves.toBe('fresh');
  });

  it('is ignored once a different source is set', async () => {
    const store = memoryStore(pass('kept', NOW + 60_000));
    setAccessPassSource(async () => pass('fresh'), undefined, store);
    setAccessPassSource(async () => pass('other'));
    await flushPromises();
    await expect(passForRead()).resolves.toBe('other');
  });
});
