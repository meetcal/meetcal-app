import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { isShownByDefault } from './federations';
import { liftersOfEntries } from './lifterHistory';
import { divisionNamesItsClass } from './medals';
import { meetOfResultTitle, meetResultTitles } from './meetReads';
import { normalizeName } from './names';
import { needsRoster } from './placings';
import { takeWithinBudget, tooLargeToRead, type DocumentBudget } from './readBudget';
import { listedInSource, toApiLiftingResult, type ApiLiftingResult } from './results';
import { apiError } from './validation';

export const MEET_ROWS_READ_BUDGET = 30000;

async function rowsWithinBudget<T>(budget: DocumentBudget, meets: readonly string[], take: (limit: number) => Promise<T[]>): Promise<T[]> {
  const rows = await takeWithinBudget(budget, take);
  if (rows === null) throw apiError(413, tooLargeToRead(meets), { max: MEET_ROWS_READ_BUDGET });
  return rows;
}

export async function resultRowsOfTitles(ctx: QueryCtx, titles: readonly string[], budget: DocumentBudget, meets: readonly string[]): Promise<ApiLiftingResult[]> {
  const rows: ApiLiftingResult[] = [];
  for (const title of titles) {
    const docs = await rowsWithinBudget(budget, meets, (limit) =>
      ctx.db
        .query('lifting_results')
        .withIndex('by_meet', (q) => q.eq('meet', title))
        .take(limit),
    );
    rows.push(...docs.filter((doc) => isShownByDefault(doc.federation) && listedInSource(doc)).map(toApiLiftingResult));
  }
  return rows;
}

async function titlesSpelledLike(ctx: QueryCtx, meets: readonly string[], budget: DocumentBudget): Promise<string[]> {
  const titles = new Set<string>();
  for (const meet of meets) {
    const key = normalizeName(meet);
    const linked = await meetResultTitles(ctx, meet);
    budget.left -= linked.length;
    for (const title of linked) if (normalizeName(title) === key) titles.add(title);
  }
  return [...titles];
}

export async function medalField(ctx: QueryCtx, meets: readonly string[]) {
  const budget: DocumentBudget = { left: MEET_ROWS_READ_BUDGET };
  const titles = await titlesSpelledLike(ctx, meets, budget);
  const results = await resultRowsOfTitles(ctx, titles, budget, meets);
  if (!needsRoster(results)) return { results, roster: [], rosterMeets: new Map<string, string>() };
  const rosterMeets = new Map<string, string>();
  for (const [title, entered] of await Promise.all(meets.map(async (meet) => [meet, await meetOfResultTitle(ctx, meet)] as const))) {
    if (entered !== null) rosterMeets.set(normalizeName(title), entered);
  }
  const rostersToRead = new Set([...meets, ...rosterMeets.values()]);
  const classless = new Set(results.filter((row) => !divisionNamesItsClass(row.age)).map((row) => normalizeName(row.name)));
  const candidates: Doc<'athletes'>[] = [];
  for (const meet of rostersToRead) {
    const roster = await rowsWithinBudget(budget, meets, (limit) =>
      ctx.db.query('athletes').withIndex('by_meet', (q) => q.eq('meet', meet)).take(limit),
    );
    candidates.push(...roster.filter((row) => classless.has(normalizeName(row.name))));
  }
  const lifters = await liftersOfEntries(ctx, candidates, {
    otherRanges: 2 * meets.length + titles.length + rostersToRead.size,
    documents: budget,
    overflow: tooLargeToRead(meets),
  });
  const roster = candidates.map((row) => ({ ...row, lifter: lifters.get(row) }));
  return { results, roster, rosterMeets };
}
