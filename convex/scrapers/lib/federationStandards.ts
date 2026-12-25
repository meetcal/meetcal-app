import type { ActionCtx } from '../../_generated/server';
import { internal } from '../../_generated/api';
import type { RecordClassName } from '../parse/recordClass';
import { previewPrune, writeThenPrune } from './prune';
import { syncSummary, tally, type RowOutcome, type SyncCounts } from './recordRows';

export type FederationStandard = RecordClassName & { standardA: number; standardB?: number };

type StandardsSync = {
  job: string;
  federation: string;
  read: string;
  standards: readonly FederationStandard[];
  dryRun: boolean | undefined;
  allowShrink: boolean | undefined;
};

export async function storeFederationStandards(
  ctx: Pick<ActionCtx, 'runMutation'>,
  { job, federation, read, standards, dryRun, allowShrink = false }: StandardsSync,
): Promise<SyncCounts> {
  const prune = (options: { allowShrink: boolean; dryRun: boolean }): Promise<{ deleted: string[] }> =>
    ctx.runMutation(internal.ingest.pruneStandards, {
      federation,
      keep: standards.map(({ ageCategory, gender, weightClass }) => ({ ageCategory, gender, weightClass })),
      ...options,
    });
  if (dryRun) return { inserted: 0, updated: 0, unchanged: 0, ...(await previewPrune(prune, allowShrink)) };
  const upsert = (): Promise<RowOutcome[]> =>
    ctx.runMutation(internal.ingest.upsertStandards, {
      rows: standards.map(({ ageCategory, gender, weightClass, standardA, standardB }) => ({ federation, ageCategory, gender, weightClass, standardA, ...(standardB !== undefined && { standardB }) })),
    });
  const { written, deleted } = await writeThenPrune(prune, allowShrink, upsert);
  const stored = { ...tally(written), deleted };
  console.log(syncSummary(job, `${standards.length} ${read}`, stored));
  return stored;
}
