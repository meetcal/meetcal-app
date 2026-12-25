import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { v } from 'convex/values';
import { internal } from '../../_generated/api';
import { internalAction, type ActionCtx } from '../../_generated/server';
import { sourcesFailed } from '../../lib/cronAlerts';
import { computing, type AttemptFailed } from '../../lib/effects';
import { classKey } from '../../lib/normalize';
import { NOT_REACHED, runBudget, type RunBudget } from './budget';
import type { RequestError } from './http';
import type { WsoRecord } from './recordClass';
import { recordRow } from './recordRows';
import { parsing, runScraper, SourceUnreadable, storing } from './sourceError';

export type RegionScrape = Effect.Effect<WsoRecord[], RequestError | SourceUnreadable>;

export type WsoSource = {
  wso: string;
  scrape: RegionScrape;
};

const wsoRows = (records: WsoRecord[]) =>
  records.map((r) => recordRow({ wso: r.wso }, r));

function lastPerClass(records: WsoRecord[]): WsoRecord[] {
  const byClass = new Map<string, WsoRecord>();
  for (const record of records) {
    const key = classKey(record);
    byClass.delete(key);
    byClass.set(key, record);
  }
  return [...byClass.values()];
}

type ReplacedCounts = { inserted: number; updated: number; deleted: number; unchanged: number };

export const replaceWso = (ctx: ActionCtx, wso: string, records: WsoRecord[], allowShrink: boolean): Effect.Effect<ReplacedCounts, AttemptFailed> =>
  storing((): Promise<ReplacedCounts> => ctx.runMutation(internal.ingest.replaceWsoRecordSet, { wso, rows: wsoRows(lastPerClass(records)), allowShrink }));

export type WsoResult = { wso: string; records: WsoRecord[]; inserted: number; updated: number; unchanged: number; deleted?: number; error?: string; notReached?: boolean };

type RegionSync = { budget: RunBudget; dryRun: boolean; store: (wso: string, records: WsoRecord[]) => Effect.Effect<Partial<WsoResult>, AttemptFailed> };

const syncRegion = Effect.fnUntraced(function* ({ wso, scrape }: WsoSource, result: WsoResult, { budget, dryRun, store }: RegionSync) {
  const records = yield* budget.beforeHardStop(scrape);
  result.records = records;
  if (records.length === 0) return yield* new SourceUnreadable({ message: 'parsed 0 records (source layout changed?)' });
  if (!dryRun) Object.assign(result, yield* store(wso, records));
});

export const syncWsoSources = Effect.fnUntraced(function* (sources: readonly WsoSource[], sync: RegionSync) {
  const results: WsoResult[] = [];
  for (const source of sources) {
    const result: WsoResult = { wso: source.wso, records: [], inserted: 0, updated: 0, unchanged: 0 };
    results.push(result);
    if (sync.budget.spent()) {
      result.error = NOT_REACHED;
      result.notReached = true;
      continue;
    }
    const synced = yield* Effect.result(syncRegion(source, result, sync));
    if (Result.isFailure(synced)) {
      result.error = synced.failure.message;
      console.error(`wso records (${source.wso}): ${result.error}`);
    }
  }
  const failures = results.flatMap(({ wso, error, notReached }) => (error === undefined ? [] : [{ source: wso, error, notReached }]));
  if (failures.length && !sync.dryRun) return yield* Effect.fail(sourcesFailed('wso records', failures));
  return results;
});

function selectedSources(sources: readonly WsoSource[], only: string[] | undefined, label: string): WsoSource[] {
  const selected = sources.filter((source) => !only || only.includes(source.wso));
  if (!selected.length || (only && selected.length !== new Set(only).size)) throw new Error(`expected a supported ${label} name`);
  return selected;
}

function rowsOfOneRegion(rows: WsoRecord[], wso: string): WsoRecord[] {
  if (rows.some((row) => row.wso !== wso) || new Set(rows.map(classKey)).size !== rows.length) throw new Error(`mixed regions or duplicate ${wso} record classes`);
  return rows;
}

export function regionalRecordsAction(sources: readonly WsoSource[], label: string) {
  const syncRegions = Effect.fnUntraced(function* (ctx: ActionCtx, dryRun: boolean, only: string[] | undefined) {
    const selected = yield* computing(() => selectedSources(sources, only, label));
    const checked = selected.map(({ wso, scrape }) => ({ wso, scrape: scrape.pipe(Effect.flatMap((rows) => parsing(() => rowsOfOneRegion(rows, wso)))) }));
    return yield* syncWsoSources(checked, { budget: runBudget(), dryRun, store: (wso, records) => replaceWso(ctx, wso, records, false) });
  });
  return internalAction({
    args: { dryRun: v.optional(v.boolean()), only: v.optional(v.array(v.string())) },
    handler: async (ctx, { dryRun, only }): Promise<WsoResult[]> => await runScraper(syncRegions(ctx, dryRun ?? false, only)),
  });
}
