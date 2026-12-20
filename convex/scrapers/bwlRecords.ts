'use node';

import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { internal } from '../_generated/api';
import { fetchJson } from './lib/http';
import { BWL_RECORDS_PAGE_API, parseBwlRecords, recordsPageHtml, type BwlRecord } from './parse/bwlRecords';
import { sourcesFailed } from '../lib/cronAlerts';
import { previewPrune, writeThenPrune } from './lib/prune';
import { recordRow, type RowOutcome as Outcome, tally } from './lib/recordRows';

const PAGE_TIMEOUT_MS = 60_000;

type RunResult = {
  records: BwlRecord[];
  inserted: number;
  updated: number;
  deleted: string[];
  failedSections: string[];
  pruneRefused?: string;
};

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun, allowShrink }): Promise<RunResult> => {
    const { records, failures } = parseBwlRecords(recordsPageHtml(await fetchJson(BWL_RECORDS_PAGE_API, { timeoutMs: PAGE_TIMEOUT_MS })));
    const failedSections = failures.map(({ source }) => source);
    if (records.length === 0) {
      if (failures.length) throw sourcesFailed('bwl-records: nothing read from the British records page', failures);
      throw new Error('bwl-records: nothing parsed from the British records page');
    }
    const prune = (options: { allowShrink: boolean; dryRun: boolean }): Promise<{ deleted: string[] }> =>
      ctx.runMutation(internal.ingest.pruneRecords, {
        recordType: 'BWL',
        keep: records.map((r) => ({ ageCategory: r.ageCategory, gender: r.gender, weightClass: r.weightClass })),
        ...options,
      });
    if (dryRun) {
      const preview = failures.length ? { deleted: [] } : await previewPrune(prune, allowShrink ?? false);
      return { records, inserted: 0, updated: 0, failedSections, ...preview };
    }

    const upsert = (): Promise<Outcome[]> =>
      ctx.runMutation(internal.ingest.upsertRecords, {
        allowShrink: allowShrink ?? false,
        rows: records.map((r) => recordRow({ recordType: r.recordType }, r)),
      });
    const log = (outcomes: Outcome[], deleted: string[]) => {
      const { inserted, updated } = tally(outcomes);
      console.log(`bwl-records: ${records.length} parsed, ${inserted} inserted, ${updated} updated, ${deleted.length} deleted${deleted.length ? ` (${deleted.join(', ')})` : ''}`);
      return { inserted, updated };
    };
    if (failures.length) {
      log(await upsert(), []);
      throw sourcesFailed('bwl-records: sections not read, stale classes not pruned', failures);
    }
    const { written, deleted } = await writeThenPrune(prune, allowShrink ?? false, upsert);
    return { records, ...log(written, deleted), deleted, failedSections };
  },
});
