import { internal } from '../_generated/api';
import type { MutationCtx, QueryCtx } from '../_generated/server';

export const REFRESH_BUSY_RETRY_MS = 30 * 1000;

export const REBUILD_WAIT_MS = 60 * 1000;

export const REBUILD_STALE_MS = 15 * 60 * 1000;

export type Hint = { id: string; kind: string; key: string; seq: number; since?: string };

export const REBUILD_STAGES = ['scan', 'histories', 'prune', 'nat', 'meets', 'reference', 'sweep'] as const;

export type RebuildStage = (typeof REBUILD_STAGES)[number];

export type RebuildPosition = {
  stage: RebuildStage;
  offset: number;
  after?: string;
  cursor?: string;
  startedAt: number;
  again: boolean;
};

export type RefreshBegin = {
  rebuilding: boolean;
  rebuildHeartbeat: number | null;
  rebuildPosition: RebuildPosition | null;
  lease: number | null;
  busy: boolean;
};

export type HintPage = {
  hints: Hint[];
  overflow: boolean;
  more: boolean;
  lastRead: number | null;
};

export const HINT_DELETE_BATCH = 1000;

export const STAGE_BUDGET_MS = 3 * 60 * 1000;

export const REFRESH_DELAY_MS = 5000;

export async function refreshState(ctx: QueryCtx) {
  return await ctx.db
    .query('view_state')
    .withIndex('by_name', (q) => q.eq('name', 'refresh'))
    .unique();
}

export async function scheduleRefresh(ctx: MutationCtx, delayMs: number = REFRESH_DELAY_MS): Promise<void> {
  const state = await refreshState(ctx);
  if (state?.scheduled) return;
  await ctx.scheduler.runAfter(delayMs, internal.views.refresh, {});
  if (state) await ctx.db.patch(state._id, { scheduled: true });
  else await ctx.db.insert('view_state', { name: 'refresh', scheduled: true, baseline: [] });
}
