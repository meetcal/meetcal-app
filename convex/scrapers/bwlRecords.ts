'use node';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { fetchJson } from './lib/http';
import { fetchJsonRetrying } from './lib/transientFetch';
import { BWL_MASTERS_URL, MASTERS_GROUPS, britishGroups, parseBritishMasters } from './parse/bwlMasters';
import { BWL_RECORD_AGES, BWL_RECORDS_PAGE_API, parseBwlRecords, recordsPageHtml, type BwlRecord } from './parse/bwlRecords';
import { syncRecordType, type RecordSyncResult } from './lib/recordSync';

const PAGE_TIMEOUT_MS = 60_000;

const args = { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) };

export const run = internalAction({
  args,
  handler: async (ctx, { dryRun, allowShrink }): Promise<RecordSyncResult<BwlRecord>> => {
    const { records, failures } = parseBwlRecords(recordsPageHtml(await fetchJson(BWL_RECORDS_PAGE_API, { timeoutMs: PAGE_TIMEOUT_MS })));
    return await syncRecordType(ctx, { job: 'bwl-records', recordType: 'BWL', source: 'the British records page', records, failures, groups: britishGroups(BWL_RECORD_AGES), dryRun, allowShrink });
  },
});

export const masters = internalAction({
  args,
  handler: async (ctx, { dryRun, allowShrink }): Promise<RecordSyncResult<ReturnType<typeof parseBritishMasters>[number]>> => {
    const records = parseBritishMasters(await fetchJsonRetrying(BWL_MASTERS_URL, { timeoutMs: PAGE_TIMEOUT_MS }));
    return await syncRecordType(ctx, { job: 'bwl-masters-records', recordType: 'BWL', source: 'British Masters', records, failures: [], groups: MASTERS_GROUPS, dryRun, allowShrink });
  },
});
