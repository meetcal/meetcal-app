import { scheduledCleanup } from '../convex/connectors';
import { run, watchdog } from '../convex/cronJobs';
import { fakeMutationCtx, handlerOf } from './support/fakeDb';

const expiredRows = () => ({
  connector_clients: [{ name: 'Old', redirects: [], expiresAt: 0 }],
  connector_grants: [{ key: 'k', clientId: 'c', name: 'Old', redirect: 'r', state: '', challenge: '', expiresAt: 0, stage: 'pending' }],
});

const untouchedCtx = () => ({
  runMutation: jest.fn(),
  runQuery: jest.fn(),
  runAction: jest.fn(),
  scheduler: { runAfter: jest.fn() },
});

describe('scheduled jobs run only where ENABLE_CRONS is true', () => {
  const saved = process.env.ENABLE_CRONS;
  afterEach(() => {
    if (saved === undefined) delete process.env.ENABLE_CRONS;
    else process.env.ENABLE_CRONS = saved;
  });

  it.each([undefined, 'false', '1', 'TRUE'])('does nothing for ENABLE_CRONS=%s: no run recorded, no alert, no work', async (value) => {
    if (value === undefined) delete process.env.ENABLE_CRONS;
    else process.env.ENABLE_CRONS = value;
    const ctx = untouchedCtx();
    await handlerOf<{ job: string }, unknown>(run)(ctx, { job: 'views-refresh' });
    await handlerOf<{ job: string }, unknown>(run)(ctx, { job: 'wso-records', continuations: 1, pending: ['Texas'] } as never);
    expect(await handlerOf<Record<string, never>, unknown>(watchdog)(ctx, {})).toEqual([]);
    for (const call of [ctx.runMutation, ctx.runQuery, ctx.runAction, ctx.scheduler.runAfter]) expect(call).not.toHaveBeenCalled();
    const { ctx: mutationCtx, rows, reads } = fakeMutationCtx(expiredRows());
    await handlerOf<Record<string, never>, unknown>(scheduledCleanup)(mutationCtx, {});
    expect(reads.count).toBe(0);
    expect(rows('connector_clients')).toHaveLength(1);
    expect(rows('connector_grants')).toHaveLength(1);
  });

  it('still rejects an unknown job while disabled', async () => {
    delete process.env.ENABLE_CRONS;
    await expect(handlerOf<{ job: string }, unknown>(run)(untouchedCtx(), { job: 'no-such-job' })).rejects.toThrow('unknown cron job no-such-job');
  });

  it('runs the job and expires connector authorizations when ENABLE_CRONS is true', async () => {
    process.env.ENABLE_CRONS = 'true';
    const ctx = { ...untouchedCtx(), runMutation: jest.fn(async (_fn: unknown, args: Record<string, unknown>) => ('due' in args ? null : 'error' in args ? [] : undefined)), runQuery: jest.fn(async () => []) };
    await handlerOf<{ job: string }, unknown>(run)(ctx, { job: 'complete-ended-meets' });
    expect(ctx.runMutation.mock.calls.at(-1)?.[1]).toEqual({ job: 'complete-ended-meets', error: undefined, failedSources: undefined });
    const { ctx: mutationCtx, rows } = fakeMutationCtx(expiredRows());
    await handlerOf<Record<string, never>, unknown>(scheduledCleanup)(mutationCtx, {});
    expect(rows('connector_clients')).toEqual([]);
    expect(rows('connector_grants')).toEqual([]);
  });
});
