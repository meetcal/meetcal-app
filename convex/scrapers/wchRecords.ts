'use node';

import * as Effect from 'effect/Effect';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { fetchBytes, fetchJson, fetchText, requested, type RequestError, SLOW_SITE_TIMEOUT_MS } from './lib/http';
import type { SyncOptions } from './lib/prune';
import { readWorkbook } from './lib/xlsxRead';
import {
  WCH_RECORDS_MEDIA_API,
  WCH_RECORDS_PAGE,
  newestRecordsWorkbook,
  parseWchNationalRecords,
  recordsWorkbookLink,
  type ParsedWchRecords,
} from './parse/wchRecords';
import { WCHM_RECORDS_PAGE, parseWchMastersRecords } from './parse/wchMastersRecords';
import { WCH_FEDERATION } from '../lib/wch';
import { syncRecordType, type RecordSyncResult } from './lib/recordSync';
import { parsing, runScraper, type SourceUnreadable } from './lib/sourceError';

const recordsWorkbookUrl = Effect.gen(function* () {
  const page = yield* requested(() => fetchText(WCH_RECORDS_PAGE, { timeoutMs: SLOW_SITE_TIMEOUT_MS }));
  const linked = yield* parsing(() => recordsWorkbookLink(page));
  if (linked !== null) return linked;
  const media = yield* requested(() => fetchJson(WCH_RECORDS_MEDIA_API, { timeoutMs: SLOW_SITE_TIMEOUT_MS }));
  return yield* parsing(() => newestRecordsWorkbook(media));
});

const nationalRecords = Effect.gen(function* () {
  const url = yield* recordsWorkbookUrl;
  const bytes = yield* requested(() => fetchBytes(url, { timeoutMs: SLOW_SITE_TIMEOUT_MS }));
  return yield* parsing(() => parseWchNationalRecords(readWorkbook(bytes)));
});

const mastersRecords = Effect.gen(function* () {
  const page = yield* requested(() => fetchText(WCHM_RECORDS_PAGE, { timeoutMs: SLOW_SITE_TIMEOUT_MS }));
  return yield* parsing(() => parseWchMastersRecords(page));
});

const readSource = (source: string, read: Effect.Effect<ParsedWchRecords, RequestError | SourceUnreadable>): Effect.Effect<ParsedWchRecords> =>
  read.pipe(Effect.catch((error) => Effect.succeed({ records: [], failures: [{ source, error: error.message }] })));

const syncWchRecords = Effect.fnUntraced(function* (ctx: ActionCtx, { dryRun, allowShrink }: SyncOptions) {
  const sources = yield* Effect.all([readSource('national records', nationalRecords), readSource('masters records', mastersRecords)], { concurrency: 'unbounded' });
  return yield* syncRecordType(ctx, {
    job: 'wch-records',
    recordType: WCH_FEDERATION,
    source: 'the Canadian records',
    records: sources.flatMap((source) => source.records),
    failures: sources.flatMap((source) => source.failures),
    dryRun,
    allowShrink,
  });
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, options): Promise<RecordSyncResult> => await runScraper(syncWchRecords(ctx, options)),
});
