import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { v, type ObjectType } from 'convex/values';
import type { SourceFailure } from '../../lib/cronAlerts';
import { rejectionOf } from '../../lib/effects';
import { errorMessage } from '../../lib/errors';

export const BACKFILL_ATTEMPTS = 3;
export const BACKFILL_RETRY_DELAY_MS = 60_000;
export const MAX_REPORTED_FAILURES = 200;

const sourceFailure = v.object({ source: v.string(), error: v.string() });

export const backfillStateArgs = {
  failures: v.optional(v.array(sourceFailure)),
  failureCount: v.optional(v.number()),
  attempt: v.optional(v.number()),
};

type FailuresSoFar = Omit<ObjectType<typeof backfillStateArgs>, 'attempt'>;

export function carryFailures(soFar: FailuresSoFar, failures: readonly SourceFailure[]): Required<FailuresSoFar> {
  return {
    failureCount: (soFar.failureCount ?? 0) + failures.length,
    failures: [...(soFar.failures ?? []), ...failures.map(({ source, error }) => ({ source, error }))].slice(0, MAX_REPORTED_FAILURES),
  };
}

export type BackfillStep<Args, Done> = { next: Args } | { stop: { reason: string; resume: Args } } | { done: Done };

class BackfillStopped extends Data.TaggedError('BackfillStopped')<{ message: string }> {
  override readonly name = 'Error';
}

type Backfill<Args, Done, StepError, ScheduleError> = {
  job: string;
  functionName: string;
  args: Args;
  step: (args: Args) => Effect.Effect<BackfillStep<Args, Done>, StepError>;
  schedule: (delayMs: number, args: Args) => Effect.Effect<unknown, ScheduleError>;
};

const positionOf = <Args extends { attempt?: number }>({ attempt: _attempt, ...position }: Args): string => JSON.stringify(position);

export const runBackfillStep = Effect.fnUntraced(function* <Args extends { attempt?: number }, Done, StepError, ScheduleError>({ job, functionName, args, step, schedule }: Backfill<Args, Done, StepError, ScheduleError>) {
  const runWith = (position: string) => `by running ${functionName} (with --prod on production) with these arguments:\n${position}`;
  const attempt = args.attempt ?? 1;
  const taken = yield* Effect.exit(Effect.suspend(() => step(args)));
  if (Exit.isFailure(taken)) {
    const reason = errorMessage(rejectionOf(taken.cause));
    if (attempt >= BACKFILL_ATTEMPTS) return yield* new BackfillStopped({ message: `${job} backfill stopped after ${attempt} attempts: ${reason}. Resume it ${runWith(positionOf(args))}` });
    console.error(`${job} backfill: attempt ${attempt} of ${positionOf(args)} failed, retrying: ${reason}`);
    yield* schedule(BACKFILL_RETRY_DELAY_MS, { ...args, attempt: attempt + 1 });
    return null;
  }
  const outcome = taken.value;
  if ('done' in outcome) return outcome.done;
  if ('stop' in outcome) return yield* new BackfillStopped({ message: `${job} backfill ${outcome.stop.reason}. Read them again ${runWith(positionOf(outcome.stop.resume))}` });
  console.log(`${job} backfill: next ${positionOf(outcome.next)}`);
  yield* schedule(0, outcome.next);
  return null;
});
