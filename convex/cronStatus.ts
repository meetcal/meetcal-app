import { CRON_JOBS_MAX, readAll } from './lib/boundedRead';
import { v } from 'convex/values';
import { internalMutation, internalQuery, type QueryCtx } from './_generated/server';
import { afterRun, queuedNotices, watch, type Alerting, type Notice } from './lib/cronAlerts';

async function statusOf(ctx: Pick<QueryCtx, 'db'>, job: string) {
  return await ctx.db
    .query('cron_status')
    .withIndex('by_job', (q) => q.eq('job', job))
    .first();
}

export const start = internalMutation({
  args: { job: v.string() },
  handler: async (ctx, { job }) => {
    const existing = await statusOf(ctx, job);
    const run = { job, startedAt: Date.now(), status: 'running' as const, finishedAt: undefined, error: undefined };
    if (existing) await ctx.db.patch(existing._id, run);
    else await ctx.db.insert('cron_status', run);
  },
});

const MAX_ERROR_CHARS = 4000;

export const finish = internalMutation({
  args: { job: v.string(), error: v.optional(v.string()), failedSources: v.optional(v.array(v.string())) },
  handler: async (ctx, { job, error: fullError, failedSources: sources }): Promise<Notice[]> => {
    const error = fullError === undefined || fullError.length <= MAX_ERROR_CHARS ? fullError : `${fullError.slice(0, MAX_ERROR_CHARS)}… (truncated)`;
    const existing = await statusOf(ctx, job);
    const outcome = error === undefined ? ({ ok: true } as const) : { ok: false as const, error, failedSources: sources };
    const { alerting, failedSources, notice } = afterRun(job, existing?.alerting as Alerting | undefined, outcome, existing?.failedSources);
    const unsent = [...(existing?.unsent ?? []), ...(notice ? [{ kind: notice.kind, detail: notice.detail }] : [])];
    const fields = { finishedAt: Date.now(), status: error === undefined ? ('ok' as const) : ('error' as const), error, alerting, failedSources, unsent };
    if (existing) await ctx.db.patch(existing._id, fields);
    else await ctx.db.insert('cron_status', { job, startedAt: Date.now(), ...fields });
    return queuedNotices(job, unsent);
  },
});

export const raiseAlert = internalMutation({
  args: { job: v.string(), due: v.number() },
  handler: async (ctx, { job, due }): Promise<Notice | null> => {
    const existing = await statusOf(ctx, job);
    const notice = watch(job, existing ?? null, due, Date.now());
    if (!existing || !notice) return null;
    await ctx.db.patch(existing._id, {
      alerting: notice.kind,
      unsent: [...(existing.unsent ?? []), { kind: notice.kind, detail: notice.detail }],
    });
    return notice;
  },
});

export const markSent = internalMutation({
  args: { job: v.string(), sent: v.array(v.object({ kind: v.string(), detail: v.string() })) },
  handler: async (ctx, { job, sent }) => {
    const existing = await statusOf(ctx, job);
    if (!existing?.unsent) return;
    const remaining = [...existing.unsent];
    for (const s of sent) {
      const at = remaining.findIndex((u) => u.kind === s.kind && u.detail === s.detail);
      if (at !== -1) remaining.splice(at, 1);
    }
    await ctx.db.patch(existing._id, { unsent: remaining.length ? remaining : undefined });
  },
});

export const queuedWhileAlerting = internalQuery({
  args: { job: v.string() },
  handler: async (ctx, { job }): Promise<Notice[]> => {
    const status = await statusOf(ctx, job);
    if (!status?.alerting) return [];
    return queuedNotices(job, status.unsent);
  },
});

export const failedSources = internalQuery({
  args: { job: v.string() },
  handler: async (ctx, { job }): Promise<string[]> => (await statusOf(ctx, job))?.failedSources ?? [],
});

export const all = internalQuery({
  args: {},
  handler: async (ctx) => await readAll(ctx.db.query('cron_status'), CRON_JOBS_MAX, 'cron jobs'),
});
