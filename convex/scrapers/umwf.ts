'use node';

import { errorMessage } from '../lib/errors';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { internal } from '../_generated/api';
import { fetchText } from './lib/http';
import {
  MEN_BASE_URL,
  MEN_SHEETS,
  parseUmwfSheet,
  sheetCsvUrl,
  WOMEN_BASE_URL,
  WOMEN_SHEETS,
  type UmwfRecord,
} from './parse/umwf';
import { sourcesFailed, type SourceFailure } from '../lib/cronAlerts';
import { previewPrune, writeThenPrune } from './lib/prune';
import { recordRow, type RowOutcome, tally } from './lib/recordRows';

type RunResult = { records: UmwfRecord[]; failedTabs: string[]; inserted: number; updated: number; deleted: string[]; pruneRefused?: string };

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, allowShrink }): Promise<RunResult> => {
    const records: UmwfRecord[] = [];
    const groups: { ageCategory: string; gender: string }[] = [];
    const failures: SourceFailure[] = [];
    for (const [baseUrl, sheets, gender] of [
      [MEN_BASE_URL, MEN_SHEETS, 'men'],
      [WOMEN_BASE_URL, WOMEN_SHEETS, 'women'],
    ] as const) {
      for (const [ageCategory, gid] of sheets) {
        const source = `${gender} ${ageCategory}`;
        try {
          const tab = parseUmwfSheet(await fetchText(sheetCsvUrl(baseUrl, gid)), ageCategory, gender);
          if (tab.length === 0) throw new Error('parsed 0 records (layout changed?)');
          records.push(...tab);
          groups.push({ ageCategory, gender });
        } catch (error) {
          failures.push({ source, error: errorMessage(error) });
        }
      }
    }
    const failedTabs = failures.map(({ source, error }) => `${source}: ${error}`);
    if (failedTabs.length) console.error(`umwf: tabs skipped: ${failedTabs.join('; ')}`);
    if (records.length === 0) throw sourcesFailed('umwf: no records parsed', failures);
    const prune = (options: { allowShrink: boolean; dryRun: boolean }): Promise<{ deleted: string[] }> =>
      ctx.runMutation(internal.ingest.pruneRecords, {
        recordType: 'UMWF',
        keep: records.map((r) => ({ ageCategory: r.ageCategory, gender: r.gender, weightClass: r.weightClass })),
        groups,
        ...options,
      });
    if (dryRun) return { records, failedTabs, inserted: 0, updated: 0, ...(await previewPrune(prune, allowShrink ?? false)) };

    let result: { written: RowOutcome[]; deleted: string[] };
    try {
      result = await writeThenPrune(prune, allowShrink ?? false, () =>
        ctx.runMutation(internal.ingest.upsertRecords, {
          allowShrink: allowShrink ?? false,
          rows: records.map((r) => recordRow({ recordType: r.recordType }, r, { zeroMeansNoRecord: true })),
        }),
      );
    } catch (error) {
      throw sourcesFailed('umwf: nothing stored', [...failures, { source: 'sync', error: errorMessage(error) }]);
    }
    const { inserted, updated } = tally(result.written);
    const { deleted } = result;
    console.log(`umwf: ${records.length} parsed, ${inserted} inserted, ${updated} updated, ${deleted.length} deleted${deleted.length ? ` (${deleted.join(', ')})` : ''}`);
    if (failures.length) throw sourcesFailed(`umwf: ${failures.length} tab(s) not stored, the rest was`, failures);
    return { records, failedTabs, inserted, updated, deleted };
  },
});
