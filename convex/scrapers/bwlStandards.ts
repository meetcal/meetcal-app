'use node';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { internal } from '../_generated/api';
import { fetchJson, fetchPdf } from './lib/http';
import { pdfLines } from './lib/pdf';
import { BWL_STANDARDS_MEDIA_API, latestStandardsPdf, parseBwlStandards, type BwlStandard } from './parse/bwlStandards';
import { previewPrune, writeThenPrune } from './lib/prune';
import { tally, type RowOutcome } from './lib/recordRows';

const FEDERATION = 'BWL';

type RunResult = { pdfUrl: string; standards: BwlStandard[]; inserted: number; updated: number; deleted: string[]; pruneRefused?: string };

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, allowShrink }): Promise<RunResult> => {
    const pdfUrl = latestStandardsPdf(await fetchJson(BWL_STANDARDS_MEDIA_API));
    if (!pdfUrl) throw new Error('bwl-standards: the media library has no minimum qualification standards PDF naming a year');
    const standards = parseBwlStandards(await pdfLines(await fetchPdf(pdfUrl)));
    if (standards.length === 0) throw new Error(`bwl-standards: nothing parsed from ${pdfUrl}`);
    const prune = (options: { allowShrink: boolean; dryRun: boolean }): Promise<{ deleted: string[] }> =>
      ctx.runMutation(internal.ingest.pruneStandards, {
        federation: FEDERATION,
        keep: standards.map((s) => ({ ageCategory: s.ageCategory, gender: s.gender, weightClass: s.weightClass })),
        ...options,
      });
    if (dryRun) return { pdfUrl, standards, inserted: 0, updated: 0, ...(await previewPrune(prune, allowShrink ?? false)) };

    const { written: outcomes, deleted } = await writeThenPrune(
      prune,
      allowShrink ?? false,
      (): Promise<RowOutcome[]> => ctx.runMutation(internal.ingest.upsertStandards, { rows: standards.map((s) => ({ federation: FEDERATION, ...s })) }),
    );
    const { inserted, updated } = tally(outcomes);
    console.log(`bwl-standards: ${standards.length} parsed from ${pdfUrl}, ${inserted} inserted, ${updated} updated, ${deleted.length} deleted${deleted.length ? ` (${deleted.join(', ')})` : ''}`);
    return { pdfUrl, standards, inserted, updated, deleted };
  },
});
