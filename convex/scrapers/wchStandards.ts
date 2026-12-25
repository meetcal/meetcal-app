'use node';

import * as Effect from 'effect/Effect';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { WCH_FEDERATION } from '../lib/wch';
import { fetchPdf, fetchText, requested } from './lib/http';
import { pdfRunLines } from './lib/pdf';
import type { SyncOptions } from './lib/prune';
import { markerPdfUrls, parseWchMarkers, WCH_STANDARDS_PAGE, type WchStandard } from './parse/wchStandards';
import { storeFederationStandards } from './lib/federationStandards';
import type { SyncCounts } from './lib/recordRows';
import { decoding, parsing, runScraper, SourceUnreadable } from './lib/sourceError';

type RunResult = SyncCounts & { pdfUrls: string[]; standards: WchStandard[] };

const readMarkers = Effect.fnUntraced(function* (pdfUrls: readonly string[]) {
  const standards: WchStandard[] = [];
  for (const url of pdfUrls) {
    const bytes = yield* requested(() => fetchPdf(url));
    const pages = yield* decoding(() => pdfRunLines(bytes));
    standards.push(...(yield* parsing(() => parseWchMarkers(pages))));
  }
  const genders = [...new Set(standards.map((s) => s.gender))].sort();
  if (genders.join(',') !== 'Men,Women') {
    return yield* new SourceUnreadable({
      message: `wch-standards: the marker PDFs (${pdfUrls.join(', ')}) hold ${genders.join(' and ') || 'no'} tables, not one for men and one for women`,
    });
  }
  return standards;
});

const syncWchStandards = Effect.fnUntraced(function* (ctx: ActionCtx, { dryRun, allowShrink }: SyncOptions) {
  const page = yield* requested(() => fetchText(WCH_STANDARDS_PAGE));
  const pdfUrls = yield* parsing(() => markerPdfUrls(page, WCH_STANDARDS_PAGE));
  if (pdfUrls.length !== 2) {
    return yield* new SourceUnreadable({ message: `wch-standards: the qualifying standards page links ${pdfUrls.length} marker PDFs of its newest year, not 2 (${pdfUrls.join(', ')})` });
  }
  const standards = yield* readMarkers(pdfUrls);
  return { pdfUrls, standards, ...(yield* storeFederationStandards(ctx, { job: 'wch-standards', federation: WCH_FEDERATION, read: `parsed from ${pdfUrls.join(', ')}`, standards, dryRun, allowShrink })) };
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, options): Promise<RunResult> => await runScraper(syncWchStandards(ctx, options)),
});
