'use node';

import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { itemAt } from '../lib/json';
import { v } from 'convex/values';
import { isoDateOf } from '../lib/dates';
import { internalAction, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { everyListedMeet } from './listedMeets';
import { runScraper, storing } from './lib/sourceError';
import { listedMeetTitle, renamedMeetMessage, transformMeets, type ScrapedMeet, type TransformedMeets } from './parse/meets';
import { sourcesFailed, type SourceFailure } from '../lib/cronAlerts';
import type { ZoneFormatters } from '../lib/meetData';
import { meetStatusAt } from '../lib/meetStatus';

const LISTING = 'widget';

export function retitledMeetMessage(from: string, to: string, storedAs: string): string {
  return `Sport80 retitled ${JSON.stringify(from)} to ${JSON.stringify(to)}; the meet is kept as ${JSON.stringify(storedAs)}, and its entries follow it. Results Sport80 publishes under the new title are stored under that title`;
}

export function unlistedMeetMessage(sourceId: string, startDate: string): string {
  return `Sport80 no longer lists event ${sourceId} (starting ${startDate}): check whether it was cancelled, and remove the meet by hand if so`;
}

type SyncResult = Omit<TransformedMeets, 'meets'> & {
  fetched: number;
  meets: ScrapedMeet[];
  skippedCompleted: string[];
  inserted: string[];
  updated: number;
  unlisted: string[];
};

type SyncView = {
  stored: ({ name: string; status: string; bySource: boolean } | null)[];
  unlisted: { name: string; sourceId: string; startDate: string }[];
};
type StoredMeet = { wasInsert: boolean; wasChanged: boolean; storedAs?: string; retitledFrom?: string };

const syncMeets = Effect.fnUntraced(function* (ctx: ActionCtx, dryRun: boolean) {
  const result: SyncResult = { fetched: 0, meets: [], rejected: [], undated: [], unknownZone: [], skippedCompleted: [], inserted: [], updated: 0, unlisted: [] };
  const listed = yield* Effect.result(everyListedMeet);
  if (Result.isFailure(listed)) {
    const error = listed.failure.message;
    console.error(`meets: fetch failed: ${error}`);
    return yield* Effect.fail(sourcesFailed('meets', [{ source: LISTING, error }]));
  }
  const rows = listed.success;
  result.fetched = rows.length;
  const today = isoDateOf(Date.now());
  const { stored, unlisted } = yield* storing(
    (): Promise<SyncView> => ctx.runQuery(internal.scrapers.queries.meetsForSync, { rows: rows.map((row) => ({ name: row.name, sourceId: row.id })), today }),
  );
  const statusOf = new Map<string, string>();
  const picked = rows.filter((row, i) => {
    const meet = stored[i];
    if (meet) statusOf.set(row.name, meet.status);
    return listedMeetTitle(row.name) || meet?.bySource === true;
  });
  Object.assign(result, transformMeets(picked));
  for (const problem of result.rejected) console.error(`meets: not synced: ${problem}`);
  if (result.undated.length) console.log(`meets: dates not set yet, not synced: ${result.undated.join('; ')}`);
  for (const problem of result.unknownZone) console.warn(`meets: no time zone for ${problem}`);
  const failed: SourceFailure[] = result.rejected.map((problem) => ({ source: LISTING, error: problem }));
  for (const meet of unlisted) {
    result.unlisted.push(meet.name);
    failed.push({ source: `meet ${meet.name}`, error: unlistedMeetMessage(meet.sourceId, meet.startDate) });
  }
  if (!dryRun && result.meets.length > 0) {
    const now = Date.now();
    const formatters: ZoneFormatters = new Map();
    const skipped = (m: ScrapedMeet) => statusOf.get(m.name) === 'completed' && meetStatusAt(m, now, formatters) === 'completed';
    result.skippedCompleted = result.meets.filter(skipped).map((m) => m.name);
    const toIngest = result.meets.filter((m) => !skipped(m));
    const outcomes = yield* storing((): Promise<StoredMeet[]> => ctx.runMutation(internal.ingest.upsertMeets, { rows: toIngest }));
    result.inserted = toIngest.filter((_, i) => itemAt(outcomes, i).wasInsert).map((m) => m.name);
    toIngest.forEach((m, i) => {
      const { wasInsert, storedAs, retitledFrom } = itemAt(outcomes, i);
      if (wasInsert && storedAs) failed.push({ source: `meet ${m.name}`, error: renamedMeetMessage(m.name, storedAs) });
      if (retitledFrom !== undefined) failed.push({ source: `meet ${storedAs ?? m.name}`, error: retitledMeetMessage(retitledFrom, m.name, storedAs ?? m.name) });
    });
    result.updated = outcomes.filter((o) => !o.wasInsert && o.wasChanged).length;
    console.log(`meets: ${result.fetched} listed, ${toIngest.length} synced, ${result.inserted.length} new, ${result.updated} updated`);
  }
  if (failed.length && !dryRun) return yield* Effect.fail(sourcesFailed('meets', failed));
  return result;
});

export const run = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<SyncResult> => await runScraper(syncMeets(ctx, dryRun ?? false)),
});
