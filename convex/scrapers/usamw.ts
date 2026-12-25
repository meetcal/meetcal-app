'use node';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { fetchBytes } from './lib/http';
import { fetchPageText } from './lib/incompleteChain';
import { pdfRunLines } from './lib/pdf';
import { syncRecordType, type RecordSyncResult } from './lib/recordSync';
import type { RecordClass } from './parse/recordClass';
import { discoverRecordPdfs, PAGE_URL, parseRecordPages, PDF_OPTIONS } from './parse/usamw';

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, allowShrink }): Promise<RecordSyncResult & { urls: { Men: string; Women: string }; corrections: string[] }> => {
    const urls = discoverRecordPdfs(await fetchPageText(PAGE_URL, 45_000));
    const records: RecordClass[] = [];
    const corrections: string[] = [];
    for (const gender of ['Men', 'Women'] as const) {
      const pages = await pdfRunLines(await fetchBytes(urls[gender], 45_000), PDF_OPTIONS);
      records.push(...parseRecordPages(pages, gender, corrections));
    }
    for (const correction of corrections) console.log(`usamw: corrected ${correction}`);
    const source = 'the USA Masters record books';
    return { urls, corrections, ...(await syncRecordType(ctx, { job: 'usamw', recordType: 'USAMW', source, records, failures: [], dryRun, allowShrink })) };
  },
});
