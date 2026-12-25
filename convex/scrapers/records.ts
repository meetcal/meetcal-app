'use node';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { fetchBytes, fetchText } from './lib/http';
import { pdfLines } from './lib/pdf';
import { syncRecordType, type RecordSyncResult } from './lib/recordSync';
import { findRecordsPdfUrl, parseRecordsReport } from './parse/records';

const PAGE_URL = 'https://www.usaweightlifting.org/american-records';

const unknownAgeFailure = (code: string) => ({
  source: `age group ${code}`,
  error: `${JSON.stringify(code)} is not an age group the parser knows (parse/records.ts ageCategory); its rows were not stored`,
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, allowShrink }): Promise<RecordSyncResult & { pdfUrl: string }> => {
    const pdfUrl = findRecordsPdfUrl(await fetchText(PAGE_URL), PAGE_URL);
    if (!pdfUrl) throw new Error('records: no current American Records PDF on the page');
    const { records, unknownAgeGroups } = parseRecordsReport(await pdfLines(await fetchBytes(pdfUrl, 120_000)));
    const failures = unknownAgeGroups.map(unknownAgeFailure);
    return { pdfUrl, ...(await syncRecordType(ctx, { job: 'records', recordType: 'USAW', source: pdfUrl, records, failures, dryRun, allowShrink })) };
  },
});
