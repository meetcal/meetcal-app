import * as Effect from 'effect/Effect';
import type { FunctionReference } from 'convex/server';
import { internal } from '../_generated/api';
import type { ActionCtx } from '../_generated/server';
import { chunks } from '../lib/concurrency';
import { andAlways, attempting, type AttemptFailed } from '../lib/effects';
import { HINT_DELETE_BATCH, REFRESH_BUSY_RETRY_MS, type RefreshBegin } from './shared';

export const beginOrRetry = (ctx: ActionCtx, job: FunctionReference<'action', 'internal'>, options: { retry?: boolean } = {}): Effect.Effect<RefreshBegin, AttemptFailed> =>
  attempting((): Promise<RefreshBegin> => ctx.runMutation(internal.views.beginRefresh, { lease: true, ...options })).pipe(
    Effect.tapError(() => attempting(() => ctx.scheduler.runAfter(REFRESH_BUSY_RETRY_MS, job, {}))),
  );

export const holdingLease = <A, E>(ctx: ActionCtx, { lease }: RefreshBegin, work: Effect.Effect<A, E>): Effect.Effect<A, E | AttemptFailed> =>
  lease === null ? work : andAlways(work, attempting(() => ctx.runMutation(internal.views.releaseRefresh, { lease })));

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
