'use node';

import * as Effect from 'effect/Effect';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { fetchBytes, requested, SLOW_SITE_TIMEOUT_MS } from './lib/http';
import { fetchPageText } from './lib/incompleteChain';
import { pdfRunLines } from './lib/pdf';
import type { SyncOptions } from './lib/prune';
import { syncRecordType, type RecordSyncResult } from './lib/recordSync';
import { decoding, parsing, runScraper } from './lib/sourceError';
import type { RecordClass } from './lib/recordClass';
import { discoverRecordPdfs, PAGE_URL, parseRecordPages, PDF_OPTIONS } from './parse/usamw';

const syncUsamwRecords = Effect.fnUntraced(function* (ctx: ActionCtx, { dryRun, allowShrink }: SyncOptions) {
  const page = yield* requested(() => fetchPageText(PAGE_URL, { timeoutMs: SLOW_SITE_TIMEOUT_MS }));
  const urls = yield* parsing(() => discoverRecordPdfs(page));
  const records: RecordClass[] = [];
  const corrections: string[] = [];
  for (const gender of ['Men', 'Women'] as const) {
    const bytes = yield* requested(() => fetchBytes(urls[gender], { timeoutMs: SLOW_SITE_TIMEOUT_MS }));
    const pages = yield* decoding(() => pdfRunLines(bytes, PDF_OPTIONS));
    records.push(...(yield* parsing(() => parseRecordPages(pages, gender, corrections))));
  }
  for (const correction of corrections) console.log(`usamw: corrected ${correction}`);
  const source = 'the USA Masters record books';
  return { urls, corrections, ...(yield* syncRecordType(ctx, { job: 'usamw', recordType: 'USAMW', source, records, failures: [], dryRun, allowShrink })) };
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, options): Promise<RecordSyncResult & { urls: { Men: string; Women: string }; corrections: string[] }> => await runScraper(syncUsamwRecords(ctx, options)),
});
