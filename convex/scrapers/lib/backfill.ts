import { v } from 'convex/values';
import type { SourceFailure } from '../../lib/cronAlerts';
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

type FailuresSoFar = { failures?: SourceFailure[]; failureCount?: number };
type CarriedFailures = Required<FailuresSoFar>;

export function carryFailures(soFar: FailuresSoFar, failures: readonly SourceFailure[]): CarriedFailures {
  return {
    failureCount: (soFar.failureCount ?? 0) + failures.length,
    failures: [...(soFar.failures ?? []), ...failures.map(({ source, error }) => ({ source, error }))].slice(0, MAX_REPORTED_FAILURES),
  };
}

export type BackfillStep<Args, Done> = { next: Args } | { stop: { reason: string; resume: Args } } | { done: Done };

type Backfill<Args, Done> = {
  job: string;
  functionName: string;
  args: Args;
  step: (args: Args) => Promise<BackfillStep<Args, Done>>;
  schedule: (delayMs: number, args: Args) => Promise<unknown>;
};

const positionOf = <Args extends { attempt?: number }>({ attempt: _attempt, ...position }: Args): string => JSON.stringify(position);

export async function runBackfillStep<Args extends { attempt?: number }, Done>({ job, functionName, args, step, schedule }: Backfill<Args, Done>): Promise<Done | null> {
  const runWith = (position: string) => `by running ${functionName} (with --prod on production) with these arguments:\n${position}`;
  const attempt = args.attempt ?? 1;
  let outcome: BackfillStep<Args, Done>;
  try {
    outcome = await step(args);
  } catch (error) {
    if (attempt >= BACKFILL_ATTEMPTS) {
      throw new Error(`${job} backfill stopped after ${attempt} attempts: ${errorMessage(error)}. Resume it ${runWith(positionOf(args))}`);
    }
    console.error(`${job} backfill: attempt ${attempt} of ${positionOf(args)} failed, retrying: ${errorMessage(error)}`);
    await schedule(BACKFILL_RETRY_DELAY_MS, { ...args, attempt: attempt + 1 });
    return null;
  }
  if ('done' in outcome) return outcome.done;
  if ('stop' in outcome) throw new Error(`${job} backfill ${outcome.stop.reason}. Read them again ${runWith(positionOf(outcome.stop.resume))}`);
  console.log(`${job} backfill: next ${positionOf(outcome.next)}`);
  await schedule(0, outcome.next);
  return null;
}
