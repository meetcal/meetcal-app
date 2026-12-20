import type { ActionCtx } from '../../_generated/server';
import { internal } from '../../_generated/api';
import { previewPrune, writeThenPrune } from './prune';
import { tally, type RowOutcome } from './recordRows';

type FederationStandard = { ageCategory: string; gender: string; weightClass: string; standardA: number; standardB?: number };

type Stored = { inserted: number; updated: number; deleted: string[]; pruneRefused?: string };

export async function storeFederationStandards(
  ctx: Pick<ActionCtx, 'runMutation'>,
  federation: string,
  standards: readonly FederationStandard[],
  { dryRun, allowShrink }: { dryRun: boolean; allowShrink: boolean },
): Promise<Stored> {
  const prune = (options: { allowShrink: boolean; dryRun: boolean }): Promise<{ deleted: string[] }> =>
    ctx.runMutation(internal.ingest.pruneStandards, {
      federation,
      keep: standards.map((s) => ({ ageCategory: s.ageCategory, gender: s.gender, weightClass: s.weightClass })),
      ...options,
    });
  if (dryRun) return { inserted: 0, updated: 0, ...(await previewPrune(prune, allowShrink)) };
  const { written: outcomes, deleted } = await writeThenPrune(
    prune,
    allowShrink,
    (): Promise<RowOutcome[]> => ctx.runMutation(internal.ingest.upsertStandards, { rows: standards.map((s) => ({ federation, ...s })) }),
  );
  const { inserted, updated } = tally(outcomes);
  return { inserted, updated, deleted };
}
