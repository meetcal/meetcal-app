'use node';

import * as Effect from 'effect/Effect';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { fetchBytes, fetchText, requested, LARGE_FILE_TIMEOUT_MS } from './lib/http';
import { pdfLines } from './lib/pdf';
import type { SyncOptions } from './lib/prune';
import { syncRecordType, type RecordSyncResult } from './lib/recordSync';
import { decoding, parsing, runScraper, SourceUnreadable } from './lib/sourceError';
import { findRecordsPdfUrl, parseRecordsReport } from './parse/records';

const PAGE_URL = 'https://www.usaweightlifting.org/american-records';

const unknownAgeFailure = (code: string) => ({
  source: `age group ${code}`,
  error: `${JSON.stringify(code)} is not an age group the parser knows (parse/records.ts ageCategory); its rows were not stored`,
});

const syncUsawRecords = Effect.fnUntraced(function* (ctx: ActionCtx, { dryRun, allowShrink }: SyncOptions) {
  const page = yield* requested(() => fetchText(PAGE_URL));
  const pdfUrl = yield* parsing(() => findRecordsPdfUrl(page, PAGE_URL));
  if (!pdfUrl) return yield* new SourceUnreadable({ message: 'records: no current American Records PDF on the page' });
  const bytes = yield* requested(() => fetchBytes(pdfUrl, { timeoutMs: LARGE_FILE_TIMEOUT_MS }));
  const lines = yield* decoding(() => pdfLines(bytes));
  const { records, unknownAgeGroups } = yield* parsing(() => parseRecordsReport(lines));
  const failures = unknownAgeGroups.map(unknownAgeFailure);
  return { pdfUrl, ...(yield* syncRecordType(ctx, { job: 'records', recordType: 'USAW', source: pdfUrl, records, failures, dryRun, allowShrink })) };
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, options): Promise<RecordSyncResult & { pdfUrl: string }> => await runScraper(syncUsawRecords(ctx, options)),
});
