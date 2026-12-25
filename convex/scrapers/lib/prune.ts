import * as Effect from 'effect/Effect';

import type { AttemptFailed } from '../../lib/effects';

export type SyncOptions = { dryRun?: boolean; allowShrink?: boolean };

export type PruneOptions = { allowShrink: boolean; dryRun: boolean };
type Pruned = { deleted: string[] };
type Prune = (options: PruneOptions) => Effect.Effect<Pruned, AttemptFailed>;

export const previewPrune = Effect.fnUntraced(function* (prune: Prune, allowShrink: boolean) {
  const { deleted } = yield* prune({ allowShrink: true, dryRun: true });
  return yield* prune({ allowShrink, dryRun: true }).pipe(
    Effect.match({
      onSuccess: (): Pruned & { pruneRefused?: string } => ({ deleted }),
      onFailure: (refusal) => ({ deleted, pruneRefused: refusal.message }),
    }),
  );
});

export const writeThenPrune = Effect.fnUntraced(function* <T>(prune: Prune, allowShrink: boolean, write: Effect.Effect<T, AttemptFailed>) {
  yield* prune({ allowShrink, dryRun: true });
  const written = yield* write;
  const { deleted } = yield* prune({ allowShrink, dryRun: false });
  return { written, deleted };
});
