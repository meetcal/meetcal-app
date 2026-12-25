'use node';

import * as Effect from 'effect/Effect';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import { fetchJson, requested } from './lib/http';
import type { SyncOptions } from './lib/prune';
import { parsing, runScraper } from './lib/sourceError';
import { jsonRetried } from './lib/transientFetch';
import { BWL_MASTERS_URL, MASTERS_GROUPS, britishGroups, parseBritishMasters } from './parse/bwlMasters';
import { BWL_RECORD_AGES, BWL_RECORDS_PAGE_API, parseBwlRecords, recordsPageHtml } from './parse/bwlRecords';
import { syncRecordType, type RecordSyncResult } from './lib/recordSync';

const PAGE_TIMEOUT_MS = 60_000;

const args = { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) };

const syncBritishRecords = Effect.fnUntraced(function* (ctx: ActionCtx, { dryRun, allowShrink }: SyncOptions) {
  const page = yield* requested(() => fetchJson(BWL_RECORDS_PAGE_API, { timeoutMs: PAGE_TIMEOUT_MS }));
  const { records, failures } = yield* parsing(() => parseBwlRecords(recordsPageHtml(page)));
  return yield* syncRecordType(ctx, { job: 'bwl-records', recordType: 'BWL', source: 'the British records page', records, failures, groups: britishGroups(BWL_RECORD_AGES), dryRun, allowShrink });
});

const syncBritishMasters = Effect.fnUntraced(function* (ctx: ActionCtx, { dryRun, allowShrink }: SyncOptions) {
  const page = yield* jsonRetried(BWL_MASTERS_URL, { timeoutMs: PAGE_TIMEOUT_MS });
  const records = yield* parsing(() => parseBritishMasters(page));
  return yield* syncRecordType(ctx, { job: 'bwl-masters-records', recordType: 'BWL', source: 'British Masters', records, failures: [], groups: MASTERS_GROUPS, dryRun, allowShrink });
});

export const run = internalAction({
  args,
  handler: async (ctx, options): Promise<RecordSyncResult> => await runScraper(syncBritishRecords(ctx, options)),
});

export const masters = internalAction({
  args,
  handler: async (ctx, options): Promise<RecordSyncResult> => await runScraper(syncBritishMasters(ctx, options)),
});
