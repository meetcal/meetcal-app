'use node';

import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalAction } from '../_generated/server';
import { meetLocalDate } from '../lib/meetData';
import { pdfLines } from './lib/pdf';
import { fetchJsonRetrying, fetchPdfRetrying } from './lib/transientFetch';
import { BWL_CHAMPIONSHIP_PAGES, britishTotalsFiles, parseBritishTotals, type BritishTotals } from './parse/bwlQualifyingTotals';

type Written = { eventName: string; inserted: number; updated: number; deleted: number; unchanged: number };

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<{ sets: BritishTotals[]; written: Written[] }> => {
    const today = meetLocalDate(Date.now(), 'Europe/London');
    const files = britishTotalsFiles(await fetchJsonRetrying(BWL_CHAMPIONSHIP_PAGES), today);
    const sets: BritishTotals[] = [];
    const written: Written[] = [];
    for (const file of files) {
      const set = parseBritishTotals(file, await pdfLines(await fetchPdfRetrying(file.url)));
      if (sets.some((item) => item.eventName === set.eventName)) throw new Error('multiple British qualification documents for ' + set.eventName);
      sets.push(set);
    }
    if (!dryRun) {
      for (const { eventName, rows } of sets) {
        const counts = await ctx.runMutation(internal.ingest.replaceQualifyingTotalSet, { eventName, rows, federation: 'BWL' });
        written.push({ eventName, ...counts });
      }
      console.log('bwl-qualifying-totals', written);
    }
    return { sets, written };
  },
});
