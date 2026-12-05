/// <reference types="vite/client" />

import { convexTest } from 'convex-test';
import { getFunctionName, makeFunctionReference, type FunctionReference } from 'convex/server';
import { afterEach, beforeEach, vi } from 'vitest';
import schema from '../../convex/schema';

const convexSources = import.meta.glob('../../convex/**/*.{ts,js}');

const CONVEX_MODULES_ROOT = '../../convex/';

type ActionStepKind = 'query' | 'mutation' | 'action';
export type ActionStep = { op: ActionStepKind; name: string };
type ActionStepHook = (step: ActionStep) => Promise<void>;

let actionStepHook: ActionStepHook | null = null;
let insideActionStepHook = false;

const awaitActionStep = async (step: ActionStep) => {
  const hook = actionStepHook;
  if (hook === null || insideActionStepHook) return;
  insideActionStepHook = true;
  try {
    await hook(step);
  } finally {
    insideActionStepHook = false;
  }
};

type ActionRunner = (reference: FunctionReference<ActionStepKind, 'public' | 'internal'>, args?: Record<string, unknown>) => Promise<unknown>;

const steppedRunner = (op: ActionStepKind, run: ActionRunner): ActionRunner => async (reference, args) => {
  await awaitActionStep({ op, name: getFunctionName(reference) });
  return await run(reference, args);
};

type ActionCtxRunners = { runQuery: ActionRunner; runMutation: ActionRunner; runAction: ActionRunner };

type ActionHandler = (ctx: ActionCtxRunners, args: unknown) => unknown;

const steppedActionHandler =
  (handler: ActionHandler) =>
  (ctx: ActionCtxRunners, args: unknown) =>
    handler(
      {
        ...ctx,
        runQuery: steppedRunner('query', ctx.runQuery),
        runMutation: steppedRunner('mutation', ctx.runMutation),
        runAction: steppedRunner('action', ctx.runAction),
      },
      args,
    );

const isRecordOf = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

type RegisteredAction = object & { isAction: true; _handler: ActionHandler };

const isRegisteredAction = (value: unknown): value is RegisteredAction =>
  (typeof value === 'function' || isRecordOf(value)) && Reflect.get(value, 'isAction') === true && typeof Reflect.get(value, '_handler') === 'function';

const withSteppedActions = (loaded: unknown): Record<string, unknown> => {
  if (!isRecordOf(loaded)) throw new Error('a Convex module loaded as something other than an object');
  return Object.fromEntries(
    Object.entries(loaded).map(([name, value]) => {
      if (!isRegisteredAction(value)) return [name, value];
      const stepped = steppedActionHandler(value._handler);
      return [name, new Proxy(value, { get: (target, property) => (property === '_handler' ? stepped : Reflect.get(target, property)) })];
    }),
  );
};

const modules: Record<string, () => Promise<Record<string, unknown>>> = Object.fromEntries(
  Object.entries(convexSources).map(([path, load]) => {
    let stepped: Promise<Record<string, unknown>> | null = null;
    return [path, () => (stepped ??= load().then(withSteppedActions))];
  }),
);

export const withActionSteps = async <T>(hook: ActionStepHook, run: () => Promise<T>): Promise<T> => {
  const previous = actionStepHook;
  actionStepHook = hook;
  try {
    return await run();
  } finally {
    actionStepHook = previous;
  }
};

export type PlannedInterruption<What> = { before: string; occurrence: number; what: What };

export const interruptBeforeSteps =
  <What>(planned: readonly PlannedInterruption<What>[], perform: (what: What, step: ActionStep) => Promise<void>): ActionStepHook => {
    const seen = new Map<string, number>();
    return async (current) => {
      const occurrence = seen.get(current.name) ?? 0;
      seen.set(current.name, occurrence + 1);
      for (const { what } of planned.filter((candidate) => candidate.before === current.name && candidate.occurrence === occurrence)) {
        await perform(what, current);
      }
    };
  };

export const INJECTED_FAILURE = 'chaos: injected failure';

export const injectedFailure = (step: ActionStep) => new Error(`${INJECTED_FAILURE} before ${step.op} ${step.name}`);

export type ChaosBackend = ReturnType<typeof chaosBackend>;

export const chaosBackend = () => convexTest(schema, modules);

const MAX_CLOCK_STOPS_PER_ADVANCE = 40;
const MAX_SCHEDULED_JOBS_IN_A_CHAOS_WORLD = 2_000;

const scheduledJobs = async (t: ChaosBackend) =>
  await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query('_scheduled_functions').take(MAX_SCHEDULED_JOBS_IN_A_CHAOS_WORLD + 1);
    if (jobs.length > MAX_SCHEDULED_JOBS_IN_A_CHAOS_WORLD) {
      throw new Error(`a chaos world scheduled more than ${MAX_SCHEDULED_JOBS_IN_A_CHAOS_WORLD} jobs`);
    }
    return jobs;
  });

export const installChaosClock = (startMs: number) => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(startMs));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  return { restartClock: () => vi.setSystemTime(new Date(startMs)) };
};

export const advanceClock = (ms: number) => {
  vi.setSystemTime(new Date(Date.now() + ms));
};

const everyJob = () => true;

export const pendingJobs = async (t: ChaosBackend, matches: (name: string) => boolean = everyJob) =>
  (await scheduledJobs(t)).filter((job) => job.state.kind === 'pending' && matches(job.name));

type PendingJob = Awaited<ReturnType<typeof pendingJobs>>[number];

export const nextJobAt = async (t: ChaosBackend, matches: (name: string) => boolean = everyJob) => {
  const jobs = await pendingJobs(t, matches);
  return jobs.length === 0 ? null : Math.min(...jobs.map((job) => job.scheduledTime));
};

export const dueJobs = async (t: ChaosBackend) => (await pendingJobs(t)).filter((job) => job.scheduledTime <= Date.now());

export const advanceClockToFirstJobIfNoneDue = async (t: ChaosBackend, latestMs: number) => {
  if ((await dueJobs(t)).length > 0) return;
  const next = await nextJobAt(t);
  if (next !== null && next <= latestMs) vi.setSystemTime(new Date(Math.max(next, Date.now())));
};

const cancelJobs = async (t: ChaosBackend, jobs: readonly Pick<PendingJob, '_id'>[]) => {
  if (jobs.length === 0) return;
  await t.run(async (ctx) => {
    for (const job of jobs) await ctx.scheduler.cancel(job._id);
  });
};


const isActionFunction = async (name: string) => {
  const [path = '', exportName = 'default'] = name.split(':');
  const load = modules[`${CONVEX_MODULES_ROOT}${path}.ts`];
  if (!load) throw new Error(`No Convex module for the scheduled function ${name}`);
  return isRegisteredAction((await load())[exportName]);
};

const scheduledArgs = (job: PendingJob): Record<string, never> => {
  const [args] = job.args;
  if (!isRecordOf(args)) throw new Error(`${job.name} was scheduled without an arguments object`);
  return args as Record<string, never>;
};

export type JobOutcome = { name: string; error: unknown };

export const runJobsByHand = async (t: ChaosBackend, jobs: readonly PendingJob[]): Promise<JobOutcome[]> => {
  await cancelJobs(t, jobs);
  const outcomes: JobOutcome[] = [];
  for (const job of jobs) {
    const args = scheduledArgs(job);
    const run = (await isActionFunction(job.name))
      ? t.action(makeFunctionReference<'action'>(job.name), args)
      : t.mutation(makeFunctionReference<'mutation'>(job.name), args);
    outcomes.push({ name: job.name, error: await run.then(() => undefined, (error: unknown) => error ?? new Error(`${job.name} failed`)) });
  }
  return outcomes;
};

export const runSomeDueJobs = async (t: ChaosBackend, picks: readonly number[]) => {
  const due = await dueJobs(t);
  if (due.length === 0) return [];
  const order = picks.map((pick) => pick % due.length).filter((index, at, all) => all.indexOf(index) === at);
  return await runJobsByHand(t, order.map((index) => due[index]!));
};

export const advanceClockThroughJobs = async (
  targetMs: number,
  nextDueAt: () => Promise<number | null>,
  runDueJobs: () => Promise<unknown>,
) => {
  await runDueJobs();
  for (let stop = 0; stop < MAX_CLOCK_STOPS_PER_ADVANCE; stop += 1) {
    const next = await nextDueAt();
    if (next === null || next > targetMs) break;
    vi.setSystemTime(new Date(Math.max(next, Date.now())));
    await runDueJobs();
  }
  vi.setSystemTime(new Date(Math.max(targetMs, Date.now())));
  await runDueJobs();
};

export const runAllJobsInScheduledOrder = async (t: ChaosBackend, maxJobs: number) => {
  for (let ran = 0; ran < maxJobs; ran += 1) {
    const [next] = (await pendingJobs(t)).sort((a, b) => a.scheduledTime - b.scheduledTime || a._creationTime - b._creationTime);
    if (!next) return;
    const [outcome] = await runJobsByHand(t, [next]);
    if (outcome?.error !== undefined) throw outcome.error;
  }
  throw new Error(`More than ${maxJobs} scheduled jobs ran without the queue emptying`);
};

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
