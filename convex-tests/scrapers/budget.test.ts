import * as Effect from 'effect/Effect';
import { HARD_STOP_MS, OUT_OF_TIME, RUN_BUDGET_MS, runBudget } from '../../convex/scrapers/lib/budget';

describe("a multi-source job's time budget (#574)", () => {
  afterEach(() => jest.useRealTimers());

  it('is spent once its time has passed, and a share of it sooner', () => {
    let now = 1_000;
    const budget = runBudget({ budgetMs: 600, now: () => now });
    expect(budget.spent()).toBe(false);
    expect(budget.spent(0.5)).toBe(false);
    now += 300;
    expect(budget.spent(0.5)).toBe(true);
    expect(budget.spent()).toBe(false);
    now += 300;
    expect(budget.spent()).toBe(true);
  });

  it('stops starting sources, then stops waiting for one, before Convex stops the action at 10 minutes', () => {
    expect(RUN_BUDGET_MS).toBeLessThan(HARD_STOP_MS);
    expect(HARD_STOP_MS).toBeLessThan(10 * 60 * 1000);
  });

  it('gives a source its answer when it finishes before the hard stop', async () => {
    await expect(runBudget().orStop(Promise.resolve('read'))).resolves.toBe('read');
    await expect(runBudget().orStop(Promise.reject(new Error('GET failed with 503')))).rejects.toThrow('GET failed with 503');
  });

  it('stops waiting for a source still running at the hard stop', async () => {
    jest.useFakeTimers();
    const neverAnswers = new Promise<string>(() => {});
    const waited = runBudget({ hardStopMs: 1_000 }).orStop(neverAnswers);
    const outcome = waited.then(() => 'answered', (error: Error) => error.message);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(await outcome).toBe(OUT_OF_TIME);
  });

  it('stops waiting at a share of the budget when asked, long before the hard stop', async () => {
    jest.useFakeTimers();
    const waited = runBudget({ budgetMs: 1_000, hardStopMs: 5_000 }).orStop(new Promise<string>(() => {}), 0.75);
    const outcome = waited.then(() => 'answered', (error: Error) => error.message);
    await jest.advanceTimersByTimeAsync(749);
    await jest.advanceTimersByTimeAsync(1);
    expect(await outcome).toBe(OUT_OF_TIME);
  });

  it('stops at once for a source started after the hard stop', async () => {
    let now = 0;
    const budget = runBudget({ hardStopMs: 1_000, now: () => now });
    now = 5_000;
    await expect(budget.orStop(new Promise<string>(() => {}))).rejects.toThrow(OUT_OF_TIME);
  });

  describe('for work that can be cancelled', () => {
    beforeEach(() => jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] }));

    it('passes on the answer or the failure of work that finishes in time', async () => {
      const budget = runBudget({ hardStopMs: 1_000 });
      const failed = new Error('GET failed with 503');
      await expect(Effect.runPromise(budget.beforeHardStop(Effect.succeed('read')))).resolves.toBe('read');
      await expect(Effect.runPromise(budget.beforeHardStop(Effect.fail(failed)))).rejects.toBe(failed);
    });

    it('cancels work still running at the hard stop, so nothing after it starts', async () => {
      const started: string[] = [];
      const work = Effect.gen(function* () {
        started.push('first page');
        yield* Effect.sleep(1_500);
        started.push('second page');
      });
      const outcome = Effect.runPromise(runBudget({ hardStopMs: 1_000 }).beforeHardStop(work)).then(() => 'answered', (error: Error) => error.message);
      await jest.advanceTimersByTimeAsync(1_000);
      expect(await outcome).toBe(OUT_OF_TIME);
      await jest.advanceTimersByTimeAsync(5_000);
      expect(started).toEqual(['first page']);
    });

    it('cancels work at a share of the budget when asked, long before the hard stop', async () => {
      const cancelled = jest.fn();
      const work = Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(cancelled)));
      const outcome = Effect.runPromise(runBudget({ budgetMs: 1_000, hardStopMs: 5_000 }).beforeHardStop(work, 0.75)).then(() => 'answered', (error: Error) => error.message);
      await jest.advanceTimersByTimeAsync(749);
      expect(cancelled).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(await outcome).toBe(OUT_OF_TIME);
      expect(cancelled).toHaveBeenCalledTimes(1);
    });

    it('does not start work after the hard stop', async () => {
      let now = 0;
      const budget = runBudget({ hardStopMs: 1_000, now: () => now });
      now = 1_000;
      const start = jest.fn();
      await expect(Effect.runPromise(budget.beforeHardStop(Effect.sync(start)))).rejects.toThrow(OUT_OF_TIME);
      expect(start).not.toHaveBeenCalled();
    });
  });
});
