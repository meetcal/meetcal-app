'use node';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { internal } from '../_generated/api';
import { fetchBytes, fetchText } from './lib/http';
import { currentStandards, findStandardsPdfUrl, parseStandards, type Standard } from './parse/standards';
import { pdfLines } from './lib/pdf';
import { previewPrune, writeThenPrune } from './lib/prune';
import { tally, type RowOutcome } from './lib/recordRows';

const PAGE_URL = 'https://www.usaweightlifting.org/resources/athlete-information-and-programs/selection-procedures';


type RunResult = { pdfUrl: string; standards: Standard[]; inserted: number; updated: number; deleted: string[]; pruneRefused?: string };

export function usawToday(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, allowShrink }): Promise<RunResult> => {
    const pdfUrl = findStandardsPdfUrl(await fetchText(PAGE_URL), PAGE_URL);
    if (!pdfUrl) throw new Error('standards: no standards PDF link on the selection procedures page');
    const parsed = parseStandards(await pdfLines(await fetchBytes(pdfUrl)));
    if (parsed.length === 0) throw new Error(`standards: nothing parsed from ${pdfUrl}`);
    const standards = currentStandards(parsed, usawToday(new Date()));
    if (standards.length === 0) throw new Error(`standards: none of the ${parsed.length} parsed from ${pdfUrl} is in force today`);
    const prune = (options: { allowShrink: boolean; dryRun: boolean }): Promise<{ deleted: string[] }> =>
      ctx.runMutation(internal.ingest.pruneStandards, {
        federation: 'USAW',
        keep: standards.map((s) => ({ ageCategory: s.age_category, gender: s.gender, weightClass: s.weight_class })),
        ...options,
      });
    if (dryRun) return { pdfUrl, standards, inserted: 0, updated: 0, ...(await previewPrune(prune, allowShrink ?? false)) };

    const { written: outcomes, deleted } = await writeThenPrune(
      prune,
      allowShrink ?? false,
      (): Promise<RowOutcome[]> =>
        ctx.runMutation(internal.ingest.upsertStandards, {
          rows: standards.map((s) => ({
            ageCategory: s.age_category,
            gender: s.gender,
            weightClass: s.weight_class,
            standardA: s.standard_a,
            standardB: s.standard_b,
          })),
        }),
    );
    const { inserted, updated } = tally(outcomes);
    console.log(`standards: ${standards.length} in force, ${inserted} inserted, ${updated} updated, ${deleted.length} deleted${deleted.length ? ` (${deleted.join(', ')})` : ''}`);
    return { pdfUrl, standards, inserted, updated, deleted };
  },
});
