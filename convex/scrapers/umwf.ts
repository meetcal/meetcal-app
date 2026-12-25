'use node';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import type { SourceFailure } from '../lib/cronAlerts';
import { errorMessage } from '../lib/errors';
import { fetchText } from './lib/http';
import { syncRecordType, type RecordSyncResult } from './lib/recordSync';
import type { RecordClass, RecordGroup } from './parse/recordClass';
import { MEN_BASE_URL, MEN_SHEETS, parseUmwfSheet, sheetCsvUrl, WOMEN_BASE_URL, WOMEN_SHEETS } from './parse/umwf';

const BOOKS = [
  { gender: 'Men', baseUrl: MEN_BASE_URL, sheets: MEN_SHEETS },
  { gender: 'Women', baseUrl: WOMEN_BASE_URL, sheets: WOMEN_SHEETS },
] as const;

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, allowShrink }): Promise<RecordSyncResult> => {
    const records: RecordClass[] = [];
    const groups: RecordGroup[] = [];
    const failures: SourceFailure[] = [];
    for (const { gender, baseUrl, sheets } of BOOKS) {
      for (const [ageCategory, gid] of sheets) {
        try {
          const tab = parseUmwfSheet(await fetchText(sheetCsvUrl(baseUrl, gid)), ageCategory, gender);
          if (tab.length === 0) throw new Error('parsed 0 records (layout changed?)');
          records.push(...tab);
          groups.push({ ageCategory, gender });
        } catch (error) {
          failures.push({ source: `${gender} ${ageCategory}`, error: errorMessage(error) });
        }
      }
    }
    return await syncRecordType(ctx, { job: 'umwf', recordType: 'UMWF', source: 'the UMWF record sheets', records, failures, groups, onFailure: 'pruneReadGroups', dryRun, allowShrink });
  },
});
