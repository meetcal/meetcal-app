import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

export const RUN_BUDGET_MS = 7 * 60 * 1000;
export const HARD_STOP_MS = 9 * 60 * 1000;

export const NOT_REACHED = "not reached: the run's time budget was spent on earlier sources (run it alone with `only`, where the job takes it)";
export const OUT_OF_TIME = "stopped: still running when the run's time for it ran out (run it alone with `only`, where the job takes it)";

export class OutOfTime extends Data.TaggedError('OutOfTime')<{ message: string }> {
  override readonly name = 'Error';
}

const outOfTime = () => new OutOfTime({ message: OUT_OF_TIME });

export type RunBudget = {
  spent: (share?: number) => boolean;
  beforeHardStop: <A, E>(work: Effect.Effect<A, E>, budgetShare?: number) => Effect.Effect<A, E | OutOfTime>;
  orStop: <T>(work: Promise<T>, budgetShare?: number) => Promise<T>;
  writeOnlyBeforeTheHardStop: () => void;
};

export function runBudget(
  { budgetMs = RUN_BUDGET_MS, hardStopMs = HARD_STOP_MS, now = Date.now }: { budgetMs?: number; hardStopMs?: number; now?: () => number } = {},
): RunBudget {
  const started = now();
  const timeLeft = (budgetShare?: number) => (budgetShare === undefined ? hardStopMs : budgetMs * budgetShare) - (now() - started);
  return {
    spent: (share = 1) => now() - started >= budgetMs * share,
    beforeHardStop: (work, budgetShare) =>
      Effect.suspend(() => {
        const timeLeftMs = timeLeft(budgetShare);
        if (timeLeftMs <= 0) return Effect.fail(outOfTime());
        return Effect.timeoutOrElse(work, { duration: timeLeftMs, orElse: () => Effect.fail(outOfTime()) });
      }),
    writeOnlyBeforeTheHardStop: () => {
      if (now() - started >= hardStopMs) throw outOfTime();
    },
    orStop: async <T>(work: Promise<T>, budgetShare?: number): Promise<T> => {
      const timeLeftMs = timeLeft(budgetShare);
      if (timeLeftMs <= 0) {
        work.catch(() => {});
        throw outOfTime();
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stop = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(outOfTime()), timeLeftMs);
      });
      try {
        return await Promise.race([work, stop]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
