'use node';

import * as Effect from 'effect/Effect';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalAction, type ActionCtx } from '../_generated/server';
import { meetLocalDate } from '../lib/meetData';
import { fetchJson, fetchPdf, requested } from './lib/http';
import { pdfLines } from './lib/pdf';
import { decoding, parsing, runScraper, SourceUnreadable, storing } from './lib/sourceError';
import { BWL_CHAMPIONSHIP_PAGES, britishTotalsFiles, parseBritishTotals, type BritishTotals } from './parse/bwlQualifyingTotals';

type Written = { eventName: string; inserted: number; updated: number; deleted: number; unchanged: number };

type RunResult = { sets: BritishTotals[]; written: Written[] };

const syncBritishTotals = Effect.fnUntraced(function* (ctx: ActionCtx, dryRun: boolean | undefined) {
  const today = meetLocalDate(Date.now(), 'Europe/London');
  const pages = yield* requested(() => fetchJson(BWL_CHAMPIONSHIP_PAGES));
  const files = yield* parsing(() => britishTotalsFiles(pages, today));
  const sets: BritishTotals[] = [];
  const written: Written[] = [];
  for (const file of files) {
    const bytes = yield* requested(() => fetchPdf(file.url));
    const lines = yield* decoding(() => pdfLines(bytes));
    const set = yield* parsing(() => parseBritishTotals(file, lines));
    if (sets.some((item) => item.eventName === set.eventName)) return yield* new SourceUnreadable({ message: 'multiple British qualification documents for ' + set.eventName });
    sets.push(set);
  }
  if (!dryRun) {
    for (const { eventName, rows } of sets) {
      const counts = yield* storing((): Promise<Omit<Written, 'eventName'>> => ctx.runMutation(internal.ingest.replaceQualifyingTotalSet, { eventName, rows, federation: 'BWL' }));
      written.push({ eventName, ...counts });
    }
    console.log('bwl-qualifying-totals', written);
  }
  return { sets, written };
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<RunResult> => await runScraper(syncBritishTotals(ctx, dryRun)),
});
