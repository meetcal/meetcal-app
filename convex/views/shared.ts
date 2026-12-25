import * as Effect from 'effect/Effect';
import type { FunctionReference } from 'convex/server';
import { internal } from '../_generated/api';
import type { ActionCtx, MutationCtx, QueryCtx } from '../_generated/server';
import { chunks } from '../lib/concurrency';
import { andAlways, attempting, type AttemptFailed } from '../lib/effects';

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

export const beginOrRetry = (ctx: ActionCtx, job: FunctionReference<'action', 'internal'>, options: { retry?: boolean } = {}): Effect.Effect<RefreshBegin, AttemptFailed> =>
  attempting((): Promise<RefreshBegin> => ctx.runMutation(internal.views.beginRefresh, { lease: true, ...options })).pipe(
    Effect.tapError(() => attempting(() => ctx.scheduler.runAfter(REFRESH_BUSY_RETRY_MS, job, {}))),
  );

export const holdingLease = <A, E>(ctx: ActionCtx, { lease }: RefreshBegin, work: Effect.Effect<A, E>): Effect.Effect<A, E | AttemptFailed> =>
  lease === null ? work : andAlways(work, attempting(() => ctx.runMutation(internal.views.releaseRefresh, { lease })));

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

type HintRef = { id: string; seq: number };

const WRITE_CONFLICT = /changed while this mutation was being run/;

function isWriteConflict(error: unknown): boolean {
  return error instanceof Error && WRITE_CONFLICT.test(error.message);
}

type Deleted = { deleted: number; kept: HintRef[] };

const keptAll = (hints: readonly HintRef[]): Deleted => ({ deleted: 0, kept: [...hints] });

const deleteInHalves = Effect.fnUntraced(function* (ctx: ActionCtx, hints: readonly HintRef[]) {
  const half = Math.ceil(hints.length / 2);
  const first = yield* deleteOrKeep(ctx, hints.slice(0, half));
  const second = yield* deleteOrKeep(ctx, hints.slice(half));
  return { deleted: first.deleted + second.deleted, kept: [...first.kept, ...second.kept] };
});

const deleteOrKeep = (ctx: ActionCtx, hints: readonly HintRef[]): Effect.Effect<Deleted> =>
  attempting((): Promise<number> => ctx.runMutation(internal.views.deleteHints, { hints: hints.map(({ id, seq }) => ({ id, seq })) })).pipe(
    Effect.map((deleted): Deleted => ({ deleted, kept: [] })),
    Effect.catch(({ cause }) => {
      if (!isWriteConflict(cause)) {
        console.error(`views: could not delete ${hints.length} handled hint(s); the next refresh handles them`, cause);
        return Effect.succeed(keptAll(hints));
      }
      if (hints.length <= 1) {
        console.warn(`views: kept ${hints.length} hint(s) a write changed on every try to delete them; the next refresh handles them`, cause);
        return Effect.succeed(keptAll(hints));
      }
      return deleteInHalves(ctx, hints);
    }),
  );

export const deleteHandled = Effect.fnUntraced(function* (ctx: ActionCtx, hints: readonly HintRef[]): Effect.fn.Return<{ deleted: number; kept: number }> {
  let deleted = 0;
  let kept = 0;
  for (const batch of chunks(hints, HINT_DELETE_BATCH)) {
    const outcome = yield* deleteOrKeep(ctx, batch);
    deleted += outcome.deleted;
    kept += outcome.kept.length;
  }
  return { deleted, kept };
});
