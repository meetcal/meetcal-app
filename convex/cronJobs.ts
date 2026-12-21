import { errorMessage } from './lib/errors';

import { v } from 'convex/values';
import { internalAction, type ActionCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { FunctionReference } from 'convex/server';
import { scheduledJobsEnabled } from './lib/cronGate';
import { lastScheduled } from './lib/cronSchedule';
import { chainOutcome, describeFailure, latestPerSource, nextLink, queuedNotices, START_MARGIN_MS, type Notice, type RunFailure } from './lib/cronAlerts';
import { escapeHtml, sendEmail } from './lib/email';
import { pingHeartbeat } from './lib/heartbeat';
import { SPORT80_SITES } from './lib/sport80Sites';
import { WCH_SOURCES } from './lib/wch';

type Job = {
  schedule: string;
  run:
    | { kind: 'action'; fn: FunctionReference<'action', 'internal', { dryRun?: boolean }> }
    | { kind: 'sources'; runLink: (ctx: ActionCtx, pending: readonly string[] | null) => Promise<unknown> }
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

async function alert(notices: Notice[]): Promise<void> {
  if (!notices.length) return;
  for (const n of notices) console.warn(`cron alert: ${n.job} ${SUBJECTS[n.kind]}: ${n.detail}`);
  const to = process.env.ALERT_EMAIL;
  if (!to) return;
  const deployment = process.env.CONVEX_CLOUD_URL ?? '';
  const [only] = notices;
  const subject =
    only !== undefined && notices.length === 1 ? `MeetCal: ${only.job} ${SUBJECTS[only.kind]}` : `MeetCal: ${notices.length} scheduled jobs need attention`;
  const items = notices
    .map((n) => `<li><b>${escapeHtml(n.job)}</b> ${SUBJECTS[n.kind]}<pre style="white-space:pre-wrap;margin:4px 0 12px">${escapeHtml(n.detail.slice(0, 4000))}</pre></li>`)
    .join('');
  await sendEmail(to, subject, `<div style="font-family:-apple-system,Helvetica,Arial,sans-serif"><ul>${items}</ul><p style="color:#6e7781">${escapeHtml(deployment)} · Convex dashboard → Logs for the full run</p></div>`);
}

async function markAllSent(ctx: ActionCtx, notices: readonly Notice[]): Promise<void> {
  const byJob = new Map<string, { kind: string; detail: string }[]>();
  for (const { job, kind, detail } of notices) byJob.set(job, [...(byJob.get(job) ?? []), { kind, detail }]);
  for (const [job, sent] of byJob) await ctx.runMutation(internal.cronStatus.markSent, { job, sent });
}

async function finishRun(ctx: ActionCtx, job: string, outcome: RunFailure | undefined, extra: Notice[] = []): Promise<boolean> {
  const { error, failedSources } = outcome ?? { error: undefined, failedSources: undefined };
  const unsent: Notice[] = await ctx.runMutation(internal.cronStatus.finish, { job, error, failedSources });
  const notices = [...unsent, ...extra];
  if (!notices.length) return true;
  try {
    await alert(notices);
    await markAllSent(ctx, notices);
    return true;
  } catch (sendError) {
    console.error(`cron alert for ${job} could not be sent: ${errorMessage(sendError)}`);
    return false;
  }
}

const carriedFailure = v.object({ source: v.string(), error: v.string() });

export const run = internalAction({
  args: {
    job: v.string(),
    pending: v.optional(v.array(v.string())),
    carried: v.optional(v.array(carriedFailure)),
    continuations: v.optional(v.number()),
  },
  handler: async (ctx, { job, pending = [], carried = [], continuations = 0 }): Promise<void> => {
    const spec = JOBS[job];
    if (!spec) throw new Error(`unknown cron job ${job}`);
    if (!scheduledJobsEnabled()) return;
    await ctx.runMutation(internal.cronStatus.start, { job });
    let failure: unknown;
    try {
      if (spec.run.kind === 'mutation') await ctx.runMutation(spec.run.fn, {});
      else if (spec.run.kind === 'sources') await spec.run.runLink(ctx, continuations === 0 ? null : pending);
      else await ctx.runAction(spec.run.fn, {});
    } catch (error) {
      failure = error;
    }
    const described = failure === undefined ? undefined : describeFailure(failure);
    if (spec.run.kind === 'sources') {
      const next = nextLink(described, continuations === 0 ? undefined : pending, continuations);
      if (next !== null) {
        await ctx.scheduler.runAfter(0, internal.cronJobs.run, { job, pending: next.notReached, carried: latestPerSource(carried, next.failed), continuations: continuations + 1 });
        return;
      }
    }
    let watchdogQueued: Notice[] = [];
    try {
      await ctx.runMutation(internal.cronStatus.raiseAlert, {
        job: WATCHDOG_JOB,
        due: lastScheduled(WATCHDOG_SCHEDULE, Date.now() - START_MARGIN_MS),
      });
      watchdogQueued = await ctx.runQuery(internal.cronStatus.queuedWhileAlerting, { job: WATCHDOG_JOB });
    } catch (error) {
      console.error(`watchdog check from ${job} failed: ${errorMessage(error)}`);
    }
    const outcome = chainOutcome(job, carried, described, pending);
    await finishRun(ctx, job, outcome, watchdogQueued);
    if (failure !== undefined) throw failure;
    if (outcome !== undefined) throw new Error(outcome.error);
  },
});

export const watchdog = internalAction({
  args: {},
  handler: async (ctx): Promise<Notice[]> => {
    if (!scheduledJobsEnabled()) return [];
    await ctx.runMutation(internal.cronStatus.start, { job: WATCHDOG_JOB });
    let failure: unknown;
    let sent: Notice[] = [];
    try {
      sent = await sweep(ctx);
    } catch (error) {
      failure = error;
    }
    const delivered = await finishRun(ctx, WATCHDOG_JOB, failure === undefined ? undefined : describeFailure(failure));
    if (failure !== undefined) throw failure;
    if (delivered) await pingHeartbeat(process.env.HEARTBEAT_URL);
    return sent;
  },
});

async function sweep(ctx: ActionCtx): Promise<Notice[]> {
  const now = Date.now();
  const statuses = new Map((await ctx.runQuery(internal.cronStatus.all, {})).map((s) => [s.job, s]));
  const pending: Notice[] = [];
  for (const [job, status] of statuses) {
    pending.push(...queuedNotices(job, status.unsent));
  }
  for (const [job, { schedule }] of Object.entries(JOBS)) {
    const notice: Notice | null = await ctx.runMutation(internal.cronStatus.raiseAlert, { job, due: lastScheduled(schedule, now - START_MARGIN_MS) });
    if (notice) pending.push(notice);
  }
  if (pending.length === 0) return [];
  await alert(pending);
  await markAllSent(ctx, pending);
  return pending;
}
