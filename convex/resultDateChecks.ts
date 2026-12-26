import { eventResultDocs } from './lib/meetReads';
import { v } from 'convex/values';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { internalAction, internalQuery, type ActionCtx } from './_generated/server';
import { internal } from './_generated/api';
import { MEETS_OF_ONE_NAME_MAX } from './lib/boundedRead';
import { sourcesFailed } from './lib/cronAlerts';
import { attempting, computing, runHandler } from './lib/effects';
import { logInLines } from './lib/logLines';
import { meetsNamed } from './lib/meetData';
import { ACCEPTED_RESULT_DATES } from './lib/resultDateBaseline';
import { reviewResultDates, type ResultDateProblem } from './lib/resultDateReview';
import { eventDateReport, spansSeveralMeets, type EventDateOutliers, type ResultDateOutliers } from './lib/resultDates';
import { listedInSource } from './lib/results';
import { compareBytes } from './lib/sort';

type EventDates = { eventId: string; meet: string; dates: Record<string, number> };

const RESULT_DATE_PAGE = 4000;

export const resultDatePage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }): Promise<{ groups: EventDates[]; cursor: string; isDone: boolean }> => {
    const page = await ctx.db
      .query('lifting_results')
      .withIndex('by_event_and_name')
      .paginate({ cursor, numItems: RESULT_DATE_PAGE });
    const groups = new Map<string, EventDates>();
    for (const row of page.page.filter(listedInSource)) {
      const id = JSON.stringify([row.eventId, row.meet]);
      const group = groups.get(id) ?? { eventId: row.eventId, meet: row.meet, dates: {} };
      group.dates[row.date] = (group.dates[row.date] ?? 0) + 1;
      groups.set(id, group);
    }
    return { groups: [...groups.values()], cursor: page.continueCursor, isDone: page.isDone };
  },
});

const MANY_DATES = 5;

const rowCount = (dates: Record<string, number>) => Object.values(dates).reduce((sum, n) => sum + n, 0);

export function suspectDateCounts(days: number, rows: number): boolean {
  return days >= MANY_DATES && days * 3 >= rows;
}

export function suspectResultDates(dates: Record<string, number>): boolean {
  return suspectDateCounts(Object.keys(dates).length, rowCount(dates));
}

type ReadCtx = Pick<ActionCtx, 'runQuery'>;

const eventDateGroups = Effect.fnUntraced(function* (ctx: ReadCtx) {
  const merged = new Map<string, EventDates>();
  let cursor: string | null = null;
  for (;;) {
    const from: string | null = cursor;
    const page: { groups: EventDates[]; cursor: string; isDone: boolean } = yield* attempting(() => ctx.runQuery(internal.resultDateChecks.resultDatePage, { cursor: from }));
    for (const group of page.groups) {
      const id = JSON.stringify([group.eventId, group.meet]);
      const into = merged.get(id);
      if (!into) merged.set(id, group);
      else for (const [date, n] of Object.entries(group.dates)) into.dates[date] = (into.dates[date] ?? 0) + n;
    }
    if (page.isDone) return [...merged.values()].sort((a, b) => compareBytes(a.eventId, b.eventId) || compareBytes(a.meet, b.meet));
    cursor = page.cursor;
  }
});

function problemsOf(groups: readonly EventDates[]): ResultDateProblem[] {
  return groups
    .filter((group) => suspectResultDates(group.dates))
    .map(({ eventId, meet, dates }) => {
      const sorted = Object.keys(dates).sort();
      return { eventId, meet, rows: rowCount(dates), dates: sorted.length, first: sorted[0] ?? '', last: sorted[sorted.length - 1] ?? '' };
    });
}

export const resultDateProblems = internalAction({
  args: {},
  handler: (ctx): Promise<ResultDateProblem[]> => runHandler(eventDateGroups(ctx).pipe(Effect.map(problemsOf))),
});

export const eventDateOutliers = internalQuery({
  args: { eventId: v.string(), meet: v.string() },
  handler: async (ctx, { eventId, meet }): Promise<EventDateOutliers> => {
    const rows = (
      await eventResultDocs(ctx, eventId)
    )
      .filter((row) => row.meet === meet && listedInSource(row))
      .map((row) => ({ id: row._id, name: row.name, date: row.date, division: row.age ?? null, total: row.total ?? null }))
      .sort((x, y) => compareBytes(x.name, y.name));
    const stored = (await meetsNamed(ctx, meet, MEETS_OF_ONE_NAME_MAX)).map(({ startDate, endDate }) => ({ startDate, endDate }));
    return eventDateReport(eventId, meet, rows, stored);
  },
});

const outliersOf = Effect.fnUntraced(function* (ctx: ReadCtx, groups: readonly EventDates[]) {
  const found: ResultDateOutliers = { events: [], unread: [] };
  for (const { eventId, meet, dates } of groups) {
    if (!spansSeveralMeets(dates)) continue;
    const read = yield* Effect.result(attempting((): Promise<EventDateOutliers> => ctx.runQuery(internal.resultDateChecks.eventDateOutliers, { eventId, meet })));
    if (Result.isFailure(read)) found.unread.push({ eventId, meet, error: read.failure.message });
    else if (read.success.clusters.length > 0 || read.success.unreadable.length > 0) found.events.push(read.success);
  }
  return found;
});

export const resultDateOutliers = internalAction({
  args: {},
  handler: (ctx): Promise<ResultDateOutliers> => runHandler(eventDateGroups(ctx).pipe(Effect.flatMap((groups) => outliersOf(ctx, groups)))),
});

const reviewDates = Effect.fnUntraced(function* (ctx: ReadCtx) {
  const groups = yield* eventDateGroups(ctx);
  const found = yield* outliersOf(ctx, groups);
  const problems = problemsOf(groups);
  const { failures, cleared } = yield* computing(() => reviewResultDates(found, problems, ACCEPTED_RESULT_DATES));
  logInLines('result-date-health: fixed since the accepted list was written; trim ACCEPTED_RESULT_DATES', cleared);
  if (failures.length > 0) {
    return yield* Effect.fail(
      sourcesFailed(
        `result-date-health: ${failures.length} result-date findings need review (npx convex run resultDateChecks:resultDateOutliers, then resultMatches:resultDateMatches; see docs/backend.md)`,
        failures,
      ),
    );
  }
  return { outliers: found.events.length, problems: problems.length };
});

export const health = internalAction({
  args: {},
  handler: (ctx): Promise<{ outliers: number; problems: number }> => runHandler(reviewDates(ctx)),
});
