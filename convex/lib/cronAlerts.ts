import { isListOf, isRecord, isStringList } from './json';
import { ConvexError } from 'convex/values';
import { errorMessage } from './errors';

export type Alerting = 'failed' | 'missed' | 'stuck';
export type Notice = { kind: Alerting | 'recovered'; job: string; detail: string };
const NOTICE_KINDS: readonly Notice['kind'][] = ['failed', 'missed', 'stuck', 'recovered'];

export function queuedNotices(job: string, unsent: readonly { kind: string; detail: string }[] | undefined): Notice[] {
  return (unsent ?? []).map(({ kind, detail }) => {
    const known = NOTICE_KINDS.find((candidate) => candidate === kind);
    if (known === undefined) throw new Error(`${job} has a queued notice of an unknown kind ${JSON.stringify(kind)}`);
    return { job, kind: known, detail };
  });
}

export type RunOutcome = { ok: true } | { ok: false; error: string; failedSources?: readonly string[] };

export function afterRun(
  job: string,
  alerting: Alerting | undefined,
  outcome: RunOutcome,
  failingBefore?: readonly string[],
): { alerting: Alerting | undefined; failedSources?: string[]; notice?: Notice } {
  if (!outcome.ok) {
    if (alerting !== 'failed') {
      return { alerting: 'failed', failedSources: [...(outcome.failedSources ?? [])], notice: { kind: 'failed', job, detail: outcome.error } };
    }
    const failedSources = outcome.failedSources ? [...outcome.failedSources] : failingBefore ? [...failingBefore] : undefined;
    const added = outcome.failedSources && failingBefore ? outcome.failedSources.filter((source) => !failingBefore.includes(source)) : [];
    if (!added.length) return { alerting, failedSources };
    return { alerting, failedSources, notice: { kind: 'failed', job, detail: `now also failing: ${added.join(', ')}\n\n${outcome.error}` } };
  }
  if (alerting) return { alerting: undefined, notice: { kind: 'recovered', job, detail: `ran successfully again after being ${alerting}` } };
  return { alerting: undefined };
}

export type SourceFailure = { source: string; error: string; notReached?: boolean };
type FailureRecord = { source: string; error: string; notReached: boolean };
type SourcesFailedData = { message: string; failedSources: string[]; failures: FailureRecord[] };
export type RunFailure = { error: string; failedSources?: string[]; failures?: FailureRecord[] };

export function sourcesFailed(summary: string, failures: readonly SourceFailure[]): ConvexError<SourcesFailedData> {
  const message = `${summary}: ${failures.map(({ source, error }) => `${source}: ${error}`).join('; ')}`;
  const error = new ConvexError<SourcesFailedData>({
    message,
    failedSources: [...new Set(failures.map((f) => f.source))].sort(),
    failures: failures.map(({ source, error: text, notReached }) => ({ source, error: text, notReached: notReached === true })),
  });
  error.message = message;
  return error;
}

const isFailureRecord = (value: unknown): value is FailureRecord =>
  isRecord(value) && typeof value.source === 'string' && typeof value.error === 'string' && typeof value.notReached === 'boolean';

function isSourcesFailedData(data: unknown): data is SourcesFailedData {
  return isRecord(data) && typeof data.message === 'string' && isStringList(data.failedSources) && isListOf(isFailureRecord)(data.failures);
}

export function describeFailure(failure: unknown): RunFailure {
  const data = isRecord(failure) ? failure.data : undefined;
  if (isSourcesFailedData(data)) return { error: data.message, failedSources: data.failedSources, failures: data.failures };
  return { error: errorMessage(failure) };
}

export const MAX_CONTINUATIONS = 5;

export type NextLink = { notReached: string[]; failed: SourceFailure[] };

export function nextLink(failure: RunFailure | undefined, asked: readonly string[] | undefined, continuations: number): NextLink | null {
  const failures = failure?.failures ?? [];
  const notReached = failures.filter((f) => f.notReached).map((f) => f.source);
  if (notReached.length === 0 || continuations >= MAX_CONTINUATIONS) return null;
  if (asked !== undefined && notReached.length >= asked.length) return null;
  return { notReached, failed: failures.filter((f) => !f.notReached).map(({ source, error }) => ({ source, error })) };
}

export function latestPerSource<Failure extends { source: string }>(earlier: readonly Failure[], later: readonly Failure[]): Failure[] {
  const reported = new Set(later.map((f) => f.source));
  return [...earlier.filter((f) => !reported.has(f.source)), ...later];
}

export function chainOutcome(
  job: string,
  carried: readonly SourceFailure[],
  failure: RunFailure | undefined,
  pending: readonly string[] = [],
): RunFailure | undefined {
  if (failure === undefined) return carried.length === 0 ? undefined : describeFailure(sourcesFailed(`${job}: failed earlier in this run`, carried));
  if (failure.failures !== undefined) {
    return carried.length === 0 ? failure : describeFailure(sourcesFailed(`${job}: failed in this run and its continuations`, latestPerSource<SourceFailure>(carried, failure.failures)));
  }
  const left = [...carried, ...pending.map((source) => ({ source, error: `not reached: ${failure.error}` }))];
  if (left.length === 0) return failure;
  const named = describeFailure(sourcesFailed(`${job}: failed earlier in this run or not reached`, left));
  return { error: `${failure.error}\n\n${named.error}`, failedSources: named.failedSources };
}

export const START_MARGIN_MS = 30 * 60_000;
export const STUCK_AFTER_MS = 20 * 60_000;

type Status = { startedAt: number; status: 'running' | 'ok' | 'error'; alerting?: Alerting };

export function watch(job: string, status: Status | null, due: number, now: number): (Notice & { kind: 'missed' | 'stuck' }) | undefined {
  if (!status) return undefined;
  if (status.status === 'running' && now - status.startedAt > STUCK_AFTER_MS) {
    if (status.alerting === 'stuck') return undefined;
    return { kind: 'stuck', job, detail: `started ${new Date(status.startedAt).toISOString()} and has not finished` };
  }
  if (status.startedAt < due - 60_000) {
    if (status.alerting === 'missed') return undefined;
    return { kind: 'missed', job, detail: `was due at ${new Date(due).toISOString()} and has not run since ${new Date(status.startedAt).toISOString()}` };
  }
  return undefined;
}
