'use node';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { fetchJson } from './lib/http';
import { BWL_RECORDS_PAGE_API, parseBwlRecords, recordsPageHtml, type BwlRecord } from './parse/bwlRecords';
import { syncRecordType, type RecordSyncResult } from './lib/recordSync';

const PAGE_TIMEOUT_MS = 60_000;

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, allowShrink }): Promise<RecordSyncResult<BwlRecord>> => {
    const { records, failures } = parseBwlRecords(recordsPageHtml(await fetchJson(BWL_RECORDS_PAGE_API, { timeoutMs: PAGE_TIMEOUT_MS })));
    return await syncRecordType(ctx, { job: 'bwl-records', recordType: 'BWL', source: 'the British records page', records, failures, dryRun, allowShrink });
  },
});
