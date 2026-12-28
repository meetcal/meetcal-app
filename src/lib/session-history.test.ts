import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';

import type { AthleteMeetResult } from '@/data/types/athletes';
import { attempting } from '@/lib/effects';
import { promised } from '@/test-support/promising';
import { earlyHistoryStarted, historyForNames, type HistoryRead } from '@/lib/session-history';

const row = (name: string, meet = 'Meet') => ({ name, meet, date: '2026-01-01' }) as unknown as AthleteMeetResult;

const rowEach = async (names: string[]) => names.map((name) => row(name));

const reading =
  (fetch: (names: string[]) => Promise<AthleteMeetResult[]>): HistoryRead<unknown> =>
  (names) =>
    attempting(() => fetch(names));

const historyOf = (names: string[], cached: string[] | null, read: HistoryRead<unknown>, earlyRead = read) =>
  promised(
    Effect.gen(function* () {
      const early = cached && (yield* earlyHistoryStarted(cached, earlyRead));
      return yield* historyForNames(names, early, read);
    }),
  );

describe('session history read alongside the session athletes', () => {
  it('asks once for the cached names, before the fresh athletes are known', async () => {
    const fetch = jest.fn(async () => [row('A Lifter')]);
    await promised(
      Effect.gen(function* () {
        yield* earlyHistoryStarted(['A Lifter', ' ', 'A Lifter', 'B Lifter'], reading(fetch));
        expect(fetch).toHaveBeenCalledWith(['A Lifter', 'B Lifter']);
        expect(yield* earlyHistoryStarted(['', '  '], reading(fetch))).toBeNull();
      }),
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('answers from the early read when the fresh session holds the same athletes', async () => {
    const fetch = jest.fn(rowEach);
    await expect(historyOf(['a lifter', 'B  Lifter'], ['A Lifter', 'B Lifter'], reading(fetch))).resolves.toEqual([
      row('A Lifter'),
      row('B Lifter'),
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('asks only for the athletes the early read did not cover, and leaves out those who left', async () => {
    const fetch = jest.fn(rowEach);
    await expect(historyOf(['A Lifter', 'New Lifter'], ['A Lifter', 'Gone Lifter'], reading(fetch))).resolves.toEqual([
      row('A Lifter'),
      row('New Lifter'),
    ]);
    expect(fetch).toHaveBeenLastCalledWith(['New Lifter']);
  });

  it('asks for every athlete when the early read failed or never ran', async () => {
    const failing = reading(async () => {
      throw new Error('Network request failed');
    });
    const fetch = jest.fn(rowEach);
    await expect(historyOf(['A Lifter'], ['A Lifter'], reading(fetch), failing)).resolves.toEqual([row('A Lifter')]);
    await expect(historyOf(['B Lifter'], null, reading(fetch))).resolves.toEqual([row('B Lifter')]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('stops the early read when the load that started it stops', async () => {
    const stopped = jest.fn();
    const unanswered: HistoryRead<never> = () => Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(stopped)));
    const load = Effect.runFork(earlyHistoryStarted(['A Lifter'], unanswered).pipe(Effect.andThen(Effect.never)));
    expect(stopped).not.toHaveBeenCalled();
    await Effect.runPromise(Fiber.interrupt(load));
    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it('reports a bug in the early read, and still asks for every athlete', async () => {
    const reported = jest.spyOn(console, 'error').mockImplementation(() => {});
    const bug = new TypeError('not a function');
    await expect(historyOf(['A Lifter'], ['A Lifter'], reading(rowEach), () => Effect.die(bug))).resolves.toEqual([row('A Lifter')]);
    expect(reported).toHaveBeenCalledWith('Asking early for the session history hit a bug', bug);
    reported.mockRestore();
  });
});
