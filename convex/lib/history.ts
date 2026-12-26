import { isListOf, parsedAs } from './json';
import { ATHLETE_RESULTS_MAX, readAll } from './boundedRead';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import { mapInBatches } from './concurrency';
import { countedLifterOf, hasNamesakes } from './lifterKeys';
import { isShownByDefault } from './federations';
import { genderNamedByWords } from './gender';
import { sharedByHand } from './lifters';
import { sharedAffiliation, WCH_FEDERATION } from './wch';
import { isRecordProvince } from './wsoSources';
import { bestsSince, compareNewestFirst, toApiLiftingResult, unresolvedResult, type ApiLiftingResult, isApiLiftingResults, type YearBests } from './results';

export const HISTORY_READY = 'athlete_history_ready';

export async function historiesReady(ctx: QueryCtx): Promise<boolean> {
  const row = await ctx.db
    .query('data_versions')
    .withIndex('by_table', (q) => q.eq('table', HISTORY_READY))
    .unique();
  return (row?.version ?? 0) > 0;
}

async function storedRows(ctx: QueryCtx, key: string): Promise<Doc<'lifting_results'>[]> {
  return await readAll(
    ctx.db
      .query('lifting_results')
      .withIndex('by_nameKey_and_date', (q) => q.eq('nameKey', key)),
    ATHLETE_RESULTS_MAX,
    'results of one athlete',
  );
}

const settled = (rows: readonly Doc<'lifting_results'>[]) => rows.filter((row) => !unresolvedResult(row));

export async function historyRows(ctx: QueryCtx, key: string): Promise<Doc<'lifting_results'>[]> {
  return settled(await storedRows(ctx, key));
}

export async function historyWithDocs(ctx: QueryCtx, key: string): Promise<{ row: Doc<'lifting_results'>; result: ApiLiftingResult }[]> {
  const stored = await storedRows(ctx, key);
  const rows = settled(stored).sort(compareNewestFirst);
  const province = unambiguousProvince(rows);
  return rows.map((row) => {
    const result = toApiLiftingResult(row);
    if (countedLifterOf(result) === null && sharedByHand(row, stored)) result.matched_to_name = true;
    if (province && row.federation === WCH_FEDERATION && row.wchProvince === province) result.province = province;
    return { row, result };
  });
}

export const computeHistory = async (ctx: QueryCtx, key: string): Promise<ApiLiftingResult[]> => (await historyWithDocs(ctx, key)).map(({ result }) => result);

export function unambiguousProvince(rows: readonly Doc<'lifting_results'>[]) {
  const canadian = rows.filter((row) => row.federation === WCH_FEDERATION);
  const { province } = sharedAffiliation(canadian);
  if (!province || !isRecordProvince(province)) return undefined;
  const genders = new Set(canadian.map((row) => genderNamedByWords(row.age?.toLowerCase() ?? '', 'division')).filter((gender) => gender !== null));
  return genders.size <= 1 ? province : undefined;
}

export type Mark = [date: string, snatch: number, cj: number, total: number];

const isMark = (mark: unknown): mark is Mark =>
  Array.isArray(mark) && mark.length === 4 && typeof mark[0] === 'string' && typeof mark[1] === 'number' && typeof mark[2] === 'number' && typeof mark[3] === 'number';

export type Summary = { latest: ApiLiftingResult[]; marks: Mark[]; sharedName?: boolean };

function summaryFields(rows: readonly ApiLiftingResult[]) {
  const shown = rows.filter((row) => isShownByDefault(row.federation));
  const latestDate = shown[0]?.date;
  const sharedName = hasNamesakes(shown);
  return {
    latest: shown.filter((row) => row.date === latestDate),
    marks: sharedName ? [] : shown.map(markOf),
    ...(sharedName ? { sharedName } : {}),
  };
}

export function summaryOf(rows: readonly ApiLiftingResult[]) {
  const { latest, marks, sharedName } = summaryFields(rows);
  return { latest: JSON.stringify(latest), marks: JSON.stringify(marks), sharedName: sharedName ?? false };
}

export function markOf(row: ApiLiftingResult): Mark {
  return [row.date, Math.max(row.snatch_best, row.snatch1, row.snatch2, row.snatch3), Math.max(row.cj_best, row.cj1, row.cj2, row.cj3), row.total];
}

export function latestMeetBests(latest: readonly ApiLiftingResult[]): YearBests | null {
  const [newest] = latest;
  if (newest === undefined) return null;
  const meetRows = latest.filter((row) => row.date === newest.date && row.meet === newest.meet);
  return bestsSince(meetRows.map(markOf), newest.date);
}

export async function writeHistories(ctx: MutationCtx, keys: Iterable<string>): Promise<number> {
  const changed = await mapInBatches(
    [...new Set(keys)],
    READ_BATCH,
    async (key) => {
      const [rows, existing, summary] = await Promise.all([
        computeHistory(ctx, key),
        ctx.db
          .query('athlete_history')
          .withIndex('by_nameKey', (q) => q.eq('nameKey', key))
          .unique(),
        ctx.db
          .query('athlete_summary')
          .withIndex('by_nameKey', (q) => q.eq('nameKey', key))
          .unique(),
      ]);
      if (rows.length === 0) {
        if (summary) await ctx.db.delete(summary._id);
        if (!existing) return false;
        await ctx.db.delete(existing._id);
        return true;
      }
      const next = summaryOf(rows);
      if (!summary) await ctx.db.insert('athlete_summary', { nameKey: key, ...next });
      else if (summary.latest !== next.latest || summary.marks !== next.marks || summary.sharedName !== next.sharedName) await ctx.db.patch(summary._id, next);
      const json = JSON.stringify(rows);
      if (existing?.json === json) return false;
      if (existing) await ctx.db.patch(existing._id, { json });
      else await ctx.db.insert('athlete_history', { nameKey: key, json });
      return true;
    },
  );
  return changed.filter(Boolean).length;
}

const READ_BATCH = 250;

function parseSummary(doc: Pick<Doc<'athlete_summary'>, 'latest' | 'marks' | 'sharedName'>): Summary {
  const latest = parsedAs(doc.latest, isApiLiftingResults, 'an athlete summary');
  const marks = parsedAs(doc.marks, isListOf(isMark), "an athlete summary's marks");
  const sharedName = doc.sharedName ?? hasNamesakes(latest);
  return sharedName ? { latest, marks: [], sharedName } : { latest, marks };
}

export async function readSummaries(ctx: QueryCtx, keys: readonly string[], use: 'bests' | 'latest' | 'bestsFromHistory' = 'bests'): Promise<Map<string, Summary>> {
  const ready = await historiesReady(ctx);
  const entries = await mapInBatches(
    keys,
    READ_BATCH,
    async (key): Promise<[string, Summary]> => {
      if (ready && use !== 'bestsFromHistory') {
        const doc = await ctx.db
          .query('athlete_summary')
          .withIndex('by_nameKey', (q) => q.eq('nameKey', key))
          .unique();
        if (doc) {
          const summary = parseSummary(doc);
          if (use === 'latest' || doc.sharedName !== undefined || summary.marks.length <= summary.latest.length) return [key, summary];
        }
      }
      return [key, summaryFields(await readHistory(ctx, key, ready))];
    },
  );
  return new Map(entries);
}

async function readHistory(ctx: QueryCtx, key: string, ready: boolean): Promise<ApiLiftingResult[]> {
  if (!ready) return await computeHistory(ctx, key);
  const doc = await ctx.db
    .query('athlete_history')
    .withIndex('by_nameKey', (q) => q.eq('nameKey', key))
    .unique();
  return doc ? parsedAs(doc.json, isApiLiftingResults, 'an athlete history') : [];
}

export async function readHistories(ctx: QueryCtx, keys: readonly string[]): Promise<Map<string, ApiLiftingResult[]>> {
  const ready = await historiesReady(ctx);
  return new Map(await mapInBatches(keys, READ_BATCH, async (key) => [key, await readHistory(ctx, key, ready)] as const));
}
