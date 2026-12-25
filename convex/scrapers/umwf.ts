'use node';

import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { v } from 'convex/values';
import { internalAction, type ActionCtx } from '../_generated/server';
import type { SourceFailure } from '../lib/cronAlerts';
import { NOT_REACHED, runBudget } from './lib/budget';
import { fetchText, requested, THROTTLED_RETRY } from './lib/http';
import type { SyncOptions } from './lib/prune';
import { syncRecordType, type RecordSyncResult } from './lib/recordSync';
import { parsing, runScraper, SourceUnreadable } from './lib/sourceError';
import type { RecordClass, RecordGroup } from './lib/recordClass';
import { MEN_BASE_URL, MEN_SHEETS, parseUmwfSheet, sheetCsvUrl, WOMEN_BASE_URL, WOMEN_SHEETS } from './parse/umwf';

const BOOKS = [
  { gender: 'Men', baseUrl: MEN_BASE_URL, sheets: MEN_SHEETS },
  { gender: 'Women', baseUrl: WOMEN_BASE_URL, sheets: WOMEN_SHEETS },
] as const;

const readTab = Effect.fnUntraced(function* (url: string, ageCategory: string, gender: (typeof BOOKS)[number]['gender']) {
  const csv = yield* requested((signal) => fetchText(url, { retry: THROTTLED_RETRY, signal }));
  const tab = yield* parsing(() => parseUmwfSheet(csv, ageCategory, gender));
  if (tab.length === 0) return yield* new SourceUnreadable({ message: 'parsed 0 records (layout changed?)' });
  return tab;
});

const syncUmwfRecords = Effect.fnUntraced(function* (ctx: ActionCtx, { dryRun, allowShrink }: SyncOptions) {
  const records: RecordClass[] = [];
  const groups: RecordGroup[] = [];
  const failures: SourceFailure[] = [];
  const budget = runBudget();
  for (const { gender, baseUrl, sheets } of BOOKS) {
    for (const [ageCategory, gid] of sheets) {
      const source = `${gender} ${ageCategory}`;
      if (budget.spent()) {
        failures.push({ source, error: NOT_REACHED, notReached: true });
        continue;
      }
      const tab = yield* Effect.result(budget.beforeHardStop(readTab(sheetCsvUrl(baseUrl, gid), ageCategory, gender)));
      if (Result.isFailure(tab)) {
        failures.push({ source, error: tab.failure.message });
        continue;
      }
      records.push(...tab.success);
      groups.push({ ageCategory, gender });
    }
  }
  return yield* syncRecordType(ctx, { job: 'umwf', recordType: 'UMWF', source: 'the UMWF record sheets', records, failures, groups, onFailure: 'pruneReadGroups', dryRun, allowShrink });
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()), allowShrink: v.optional(v.boolean()) },
  handler: async (ctx, options): Promise<RecordSyncResult> => await runScraper(syncUmwfRecords(ctx, options)),
});
