import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { FunctionReference } from 'convex/server';
import { scheduledJobsEnabled } from './lib/cronGate';
import { lastScheduled } from './lib/cronSchedule';
import { chainOutcome, describeFailure, latestPerSource, nextLink, queuedNotices, START_MARGIN_MS, type Notice, type RunFailure, type SourceFailure } from './lib/cronAlerts';
import { attempting, computing, runHandler, thrownError } from './lib/effects';
import { sendEmail } from './lib/email';
import { escapeHtml } from './lib/escapeHtml';
import { pingHeartbeat } from './lib/heartbeat';
import { SPORT80_SITES } from './lib/sport80Sites';
import { WCH_SOURCES } from './lib/wch';
import { groupBy } from './lib/groupBy';

type Job = {
  schedule: string;
  run:
    | { kind: 'action'; fn: FunctionReference<'action', 'internal', { dryRun?: boolean }> }
    | { kind: 'sources'; runLink: (ctx: Pick<ActionCtx, 'runAction'>, pending: readonly string[] | null) => Promise<unknown> }
    | { kind: 'mutation'; fn: FunctionReference<'mutation', 'internal', Record<string, never>> };
};

export const JOBS: Record<string, Job> = {
  'complete-ended-meets': { schedule: '15 * * * *', run: { kind: 'mutation', fn: internal.ingest.updateMeetStatuses } },
  urlwatch: { schedule: '0 * * * *', run: { kind: 'action', fn: internal.scrapers.urlwatch.run } },
  'views-refresh': { schedule: '50 * * * *', run: { kind: 'action', fn: internal.views.refreshJob } },
  standards: { schedule: '15 7 * * *', run: { kind: 'action', fn: internal.scrapers.standards.run } },
  'bwl-standards': { schedule: '20 7 * * *', run: { kind: 'action', fn: internal.scrapers.bwlStandards.run } },
  'bwl-qualifying-totals': { schedule: '25 7 * * *', run: { kind: 'action', fn: internal.scrapers.bwlQualifyingTotals.run } },
  'wch-standards': { schedule: '30 7 * * *', run: { kind: 'action', fn: internal.scrapers.wchStandards.run } },
  'wch-masters-totals': { schedule: '40 7 * * *', run: { kind: 'action', fn: internal.scrapers.wchQualifyingTotals.masters } },
  'wch-qualifying-totals': { schedule: '35 7 * * *', run: { kind: 'action', fn: internal.scrapers.wchQualifyingTotals.run } },
  records: { schedule: '35 3 * * *', run: { kind: 'action', fn: internal.scrapers.records.run } },
  'umwf-records': { schedule: '55 3 * * *', run: { kind: 'action', fn: internal.scrapers.umwf.run } },
  'usamw-national-records': { schedule: '5 4 * * *', run: { kind: 'action', fn: internal.scrapers.usamw.run } },
  'iwf-world-records': { schedule: '15 4 * * *', run: { kind: 'action', fn: internal.scrapers.iwfRecords.run } },
  'bwl-records': { schedule: '25 4 * * *', run: { kind: 'action', fn: internal.scrapers.bwlRecords.run } },
  'wch-records': { schedule: '30 4 * * *', run: { kind: 'action', fn: internal.scrapers.wchRecords.run } },
  'intl-rankings': { schedule: '35 4 * * *', run: { kind: 'action', fn: internal.scrapers.intlRankings.run } },
  'bwl-masters-records': { schedule: '40 4 * * *', run: { kind: 'action', fn: internal.scrapers.bwlRecords.masters } },
  'bwl-home-nation-records': {
    schedule: '55 4 * * *',
    run: { kind: 'sources', runLink: (ctx, pending) => ctx.runAction(internal.scrapers.bwlHomeNationRecords.run, pending === null ? {} : { only: [...pending] }) },
  },
  'wch-province-records': {
    schedule: '45 4 * * *',
    run: { kind: 'sources', runLink: (ctx, pending) => ctx.runAction(internal.scrapers.wchProvinceRecords.run, pending === null ? {} : { only: [...pending] }) },
  },
  'meet-sync': { schedule: '5 5 * * *', run: { kind: 'action', fn: internal.scrapers.meets.run } },
  'usamw-events': { schedule: '35 5 * * *', run: { kind: 'action', fn: internal.scrapers.usamwEvents.run } },
  [SPORT80_SITES.USAW.resultsJob]: {
    schedule: '5 6 * * *',
    run: { kind: 'sources', runLink: (ctx, pending) => ctx.runAction(internal.scrapers.sport80.run, pending === null ? { federation: 'USAW' } : { federation: 'USAW', continuing: [...pending] }) },
  },
  [SPORT80_SITES.BWL.resultsJob]: {
    schedule: '25 6 * * *',
    run: { kind: 'sources', runLink: (ctx, pending) => ctx.runAction(internal.scrapers.sport80.run, pending === null ? { federation: 'BWL' } : { federation: 'BWL', continuing: [...pending] }) },
  },
  'wch-results-bc': {
    schedule: '55 6 * * *',
    run: { kind: 'sources', runLink: (ctx, pending) => ctx.runAction(internal.scrapers.wchResults.run, { sources: ['bc'], ...(pending === null ? {} : { only: [...pending] }) }) },
  },
  'wch-results': {
    schedule: '5 7 * * *',
    run: {
      kind: 'sources',
      runLink: (ctx, pending) =>
        ctx.runAction(internal.scrapers.wchResults.run, { sources: WCH_SOURCES.filter((source) => source !== 'bc'), ...(pending === null ? {} : { only: [...pending] }) }),
    },
  },
  'lifters-sport80': { schedule: '45 6 * * *', run: { kind: 'action', fn: internal.scrapers.lifters.run } },
  'unresolved-results': { schedule: '50 7 * * *', run: { kind: 'action', fn: internal.unresolvedResults.health } },
  'wso-records': { schedule: '40 6 * * *', run: { kind: 'sources', runLink: (ctx, pending) => ctx.runAction(internal.scrapers.wsoRecords.run, pending === null ? {} : { only: [...pending] }) } },
  entries: { schedule: '25 7 * * *', run: { kind: 'sources', runLink: (ctx, pending) => ctx.runAction(internal.scrapers.entries.run, pending === null ? {} : { only: [...pending] }) } },
  'rotate-access-pass': { schedule: '0 9 * * *', run: { kind: 'action', fn: internal.accessPass.rotate } },
  'meet-submissions-cleanup': { schedule: '20 9 * * *', run: { kind: 'mutation', fn: internal.meetSubmissions.cleanup } },
  'schedule-publications-expire': { schedule: '25 9 * * *', run: { kind: 'mutation', fn: internal.schedulePublications.expire } },
  'result-date-health': { schedule: '30 8 * * 1', run: { kind: 'action', fn: internal.resultDateChecks.health } },
};

export const WATCHDOG_SCHEDULE = '45 * * * *';
export const WATCHDOG_JOB = 'cron-watchdog';

const SUBJECTS: Record<Notice['kind'], string> = {
  failed: 'failed',
  missed: 'missed its run',
  stuck: 'did not finish',
  recovered: 'is running again',
};

function alertEmail(notices: readonly Notice[]): { subject: string; html: string } {
  const deployment = process.env.CONVEX_CLOUD_URL ?? '';
  const [only] = notices;
  const subject =
    only !== undefined && notices.length === 1 ? `MeetCal: ${only.job} ${SUBJECTS[only.kind]}` : `MeetCal: ${notices.length} scheduled jobs need attention`;
  const items = notices
    .map((n) => `<li><b>${escapeHtml(n.job)}</b> ${SUBJECTS[n.kind]}<pre style="white-space:pre-wrap;margin:4px 0 12px">${escapeHtml(n.detail.slice(0, 4000))}</pre></li>`)
    .join('');
  return { subject, html: `<div style="font-family:-apple-system,Helvetica,Arial,sans-serif"><ul>${items}</ul><p style="color:#6e7781">${escapeHtml(deployment)} · Convex dashboard → Logs for the full run</p></div>` };
}

const alert = Effect.fnUntraced(function* (notices: readonly Notice[]) {
  if (!notices.length) return;
  for (const n of notices) console.warn(`cron alert: ${n.job} ${SUBJECTS[n.kind]}: ${n.detail}`);
  const to = process.env.ALERT_EMAIL;
  if (!to) return;
  const { subject, html } = yield* computing(() => alertEmail(notices));
  yield* attempting(() => sendEmail(to, subject, html));
});

const markAllSent = Effect.fnUntraced(function* (ctx: ActionCtx, notices: readonly Notice[]) {
  for (const [job, sent] of groupBy(notices, (notice) => notice.job)) {
    yield* attempting(() => ctx.runMutation(internal.cronStatus.markSent, { job, sent: sent.map(({ kind, detail }) => ({ kind, detail })) }));
  }
});

const deliver = Effect.fnUntraced(function* (ctx: ActionCtx, notices: readonly Notice[]) {
  yield* alert(notices);
  yield* markAllSent(ctx, notices);
});

const finishRun = Effect.fnUntraced(function* (ctx: ActionCtx, job: string, outcome: RunFailure | undefined, extra: Notice[] = []) {
  const { error, failedSources } = outcome ?? { error: undefined, failedSources: undefined };
  const unsent: Notice[] = yield* attempting(() => ctx.runMutation(internal.cronStatus.finish, { job, error, failedSources }));
  const notices = [...unsent, ...extra];
  if (!notices.length) return true;
  return yield* deliver(ctx, notices).pipe(
    Effect.match({
      onSuccess: () => true,
      onFailure: (sendError) => {
        console.error(`cron alert for ${job} could not be sent: ${sendError.message}`);
        return false;
      },
    }),
  );
});

class JobFailed extends Data.TaggedError('JobFailed')<{ message: string }> {
  override readonly name = 'Error';
}

const runWork = (ctx: ActionCtx, work: Job['run'], pending: readonly string[] | null) =>
  attempting((): Promise<unknown> => {
    if (work.kind === 'mutation') return ctx.runMutation(work.fn, {});
    return work.kind === 'sources' ? work.runLink(ctx, pending) : ctx.runAction(work.fn, {});
  });

const describeResult = (ran: Result.Result<unknown, unknown>): RunFailure | undefined => (Result.isFailure(ran) ? describeFailure(thrownError(ran.failure)) : undefined);

const checkWatchdog = Effect.fnUntraced(function* (ctx: ActionCtx) {
  yield* attempting(() => ctx.runMutation(internal.cronStatus.raiseAlert, { job: WATCHDOG_JOB, due: lastScheduled(WATCHDOG_SCHEDULE, Date.now() - START_MARGIN_MS) }));
  const queued: Notice[] = yield* attempting(() => ctx.runQuery(internal.cronStatus.queuedWhileAlerting, { job: WATCHDOG_JOB }));
  return queued;
});

type Link = { job: string; pending?: string[]; carried?: SourceFailure[]; continuations?: number };

const runJob = Effect.fnUntraced(function* (ctx: ActionCtx, { job, pending = [], carried = [], continuations = 0 }: Link) {
  const spec = JOBS[job];
  if (!spec) return yield* new JobFailed({ message: `unknown cron job ${job}` });
  if (!scheduledJobsEnabled()) return;
  yield* attempting(() => ctx.runMutation(internal.cronStatus.start, { job }));
  const ran = yield* Effect.result(runWork(ctx, spec.run, continuations === 0 ? null : pending));
  const described = describeResult(ran);
  if (spec.run.kind === 'sources') {
    const next = nextLink(described, continuations === 0 ? undefined : pending, continuations);
    if (next !== null) {
      const link = { job, pending: next.notReached, carried: latestPerSource(carried, next.failed), continuations: continuations + 1 };
      yield* attempting(() => ctx.scheduler.runAfter(0, internal.cronJobs.run, link));
      return;
    }
  }
  const watchdogQueued = yield* checkWatchdog(ctx).pipe(
    Effect.catch((error) =>
      Effect.sync((): Notice[] => {
        console.error(`watchdog check from ${job} failed: ${error.message}`);
        return [];
      }),
    ),
  );
  const outcome = chainOutcome(job, carried, described, pending);
  yield* finishRun(ctx, job, outcome, watchdogQueued);
  if (Result.isFailure(ran)) return yield* Effect.fail(ran.failure);
  if (outcome !== undefined) return yield* new JobFailed({ message: outcome.error });
});

const carriedFailure = v.object({ source: v.string(), error: v.string() });

export const run = internalAction({
  args: {
    job: v.string(),
    pending: v.optional(v.array(v.string())),
    carried: v.optional(v.array(carriedFailure)),
    continuations: v.optional(v.number()),
  },
  handler: (ctx, link): Promise<void> => runHandler(runJob(ctx, link)),
});

const sweep = Effect.fnUntraced(function* (ctx: ActionCtx) {
  const now = Date.now();
  const statuses = yield* attempting(() => ctx.runQuery(internal.cronStatus.all, {}));
  const pending = yield* computing(() => [...new Map(statuses.map((s) => [s.job, s]))].flatMap(([job, status]) => queuedNotices(job, status.unsent)));
  for (const [job, { schedule }] of Object.entries(JOBS)) {
    const notice: Notice | null = yield* attempting(() => ctx.runMutation(internal.cronStatus.raiseAlert, { job, due: lastScheduled(schedule, now - START_MARGIN_MS) }));
    if (notice) pending.push(notice);
  }
  if (pending.length > 0) yield* deliver(ctx, pending);
  return pending;
});

const watch = Effect.fnUntraced(function* (ctx: ActionCtx) {
  if (!scheduledJobsEnabled()) return [];
  yield* attempting(() => ctx.runMutation(internal.cronStatus.start, { job: WATCHDOG_JOB }));
  const swept = yield* Effect.result(sweep(ctx));
  const delivered = yield* finishRun(ctx, WATCHDOG_JOB, describeResult(swept));
  if (Result.isFailure(swept)) return yield* Effect.fail(swept.failure);
  if (delivered) yield* pingHeartbeat(process.env.HEARTBEAT_URL);
  return swept.success;
});

export const watchdog = internalAction({
  args: {},
  handler: (ctx): Promise<Notice[]> => runHandler(watch(ctx)),
});
