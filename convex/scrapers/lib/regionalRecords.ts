import { v } from 'convex/values';
import { internal } from '../../_generated/api';
import { internalAction, type ActionCtx } from '../../_generated/server';
import { sourcesFailed } from '../../lib/cronAlerts';
import { errorMessage } from '../../lib/errors';
import { classKey } from '../../lib/normalize';
import { NOT_REACHED, runBudget, type RunBudget } from './budget';
import type { WsoRecord } from './recordClass';
import { recordRow } from './recordRows';

export type WsoSource = {
  wso: string;
  scrape: () => Promise<WsoRecord[]>;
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

export async function replaceWso(
  ctx: ActionCtx,
  wso: string,
  records: WsoRecord[],
  allowShrink: boolean,
): Promise<{ inserted: number; updated: number; deleted: number; unchanged: number }> {
  return await ctx.runMutation(internal.ingest.replaceWsoRecordSet, { wso, rows: wsoRows(lastPerClass(records)), allowShrink });
}

export type WsoResult = { wso: string; records: WsoRecord[]; inserted: number; updated: number; unchanged: number; deleted?: number; error?: string; notReached?: boolean };

export async function syncWsoSources(
  sources: readonly WsoSource[],
  { budget, dryRun, store }: { budget: RunBudget; dryRun: boolean; store: (wso: string, records: WsoRecord[]) => Promise<Partial<WsoResult>> },
): Promise<WsoResult[]> {
  const results: WsoResult[] = [];
  for (const source of sources) {
    const result: WsoResult = { wso: source.wso, records: [], inserted: 0, updated: 0, unchanged: 0 };
    results.push(result);
    if (budget.spent()) {
      result.error = NOT_REACHED;
      result.notReached = true;
      continue;
    }
    try {
      result.records = await budget.orStop(source.scrape());
      if (result.records.length === 0) throw new Error('parsed 0 records (source layout changed?)');
      if (!dryRun) Object.assign(result, await store(source.wso, result.records));
    } catch (error) {
      result.error = errorMessage(error);
      console.error(`wso records (${source.wso}): ${result.error}`);
    }
  }
  const failures = results.flatMap(({ wso, error, notReached }) => (error === undefined ? [] : [{ source: wso, error, notReached }]));
  if (failures.length && !dryRun) throw sourcesFailed('wso records', failures);
  return results;
}

export function regionalRecordsAction(sources: readonly WsoSource[], label: string) {
  return internalAction({
    args: { dryRun: v.optional(v.boolean()), only: v.optional(v.array(v.string())) },
    handler: async (ctx, { dryRun, only }): Promise<WsoResult[]> => {
      const selected = sources.filter((source) => !only || only.includes(source.wso));
      if (!selected.length || (only && selected.length !== new Set(only).size)) throw new Error(`expected a supported ${label} name`);
      const checked = selected.map(({ wso, scrape }) => ({
        wso,
        scrape: async () => {
          const rows = await scrape();
          if (rows.some((row) => row.wso !== wso) || new Set(rows.map(classKey)).size !== rows.length) throw new Error(`mixed regions or duplicate ${wso} record classes`);
          return rows;
        },
      }));
      return await syncWsoSources(checked, { budget: runBudget(), dryRun: dryRun ?? false, store: (wso, records) => replaceWso(ctx, wso, records, false) });
    },
  });
}
