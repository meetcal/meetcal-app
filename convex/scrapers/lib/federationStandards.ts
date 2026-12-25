import * as Effect from 'effect/Effect';

import type { ActionCtx } from '../../_generated/server';
import { internal } from '../../_generated/api';
import type { RecordClassName } from '../parse/recordClass';
import { previewPrune, writeThenPrune, type PruneOptions } from './prune';
import { syncSummary, tally, type RowOutcome, type SyncCounts } from './recordRows';
import { storing } from './sourceError';

export type FederationStandard = RecordClassName & { standardA: number; standardB?: number };

type StandardsSync = {
  job: string;
  federation: string;
  read: string;
  standards: readonly FederationStandard[];
  dryRun: boolean | undefined;
  allowShrink: boolean | undefined;
};

export const storeFederationStandards = Effect.fnUntraced(function* (
  ctx: Pick<ActionCtx, 'runMutation'>,
  { job, federation, read, standards, dryRun, allowShrink = false }: StandardsSync,
) {
  const prune = (options: PruneOptions) =>
    storing(
      (): Promise<{ deleted: string[] }> =>
        ctx.runMutation(internal.ingest.pruneStandards, {
          federation,
          keep: standards.map(({ ageCategory, gender, weightClass }) => ({ ageCategory, gender, weightClass })),
          ...options,
        }),
    );
  if (dryRun) {
    const previewed: SyncCounts = { inserted: 0, updated: 0, unchanged: 0, ...(yield* previewPrune(prune, allowShrink)) };
    return previewed;
  }
  const upsert = storing(
    (): Promise<RowOutcome[]> =>
      ctx.runMutation(internal.ingest.upsertStandards, {
        rows: standards.map(({ ageCategory, gender, weightClass, standardA, standardB }) => ({ federation, ageCategory, gender, weightClass, standardA, ...(standardB !== undefined && { standardB }) })),
      }),
  );
  const { written, deleted } = yield* writeThenPrune(prune, allowShrink, upsert);
  const stored: SyncCounts = { ...tally(written), deleted };
  console.log(syncSummary(job, `${standards.length} ${read}`, stored));
  return stored;
});
