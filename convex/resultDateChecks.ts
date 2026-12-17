import { v } from 'convex/values';
import { internalAction, internalQuery, type ActionCtx } from './_generated/server';
import { internal } from './_generated/api';
import { EVENT_RESULTS_MAX, MEETS_OF_ONE_NAME_MAX, readAll } from './lib/boundedRead';
import { sourcesFailed } from './lib/cronAlerts';
import { errorMessage } from './lib/errors';
import { logInLines } from './lib/logLines';
import { meetsNamed } from './lib/meetData';
import { ACCEPTED_RESULT_DATES } from './lib/resultDateBaseline';
import { reviewResultDates, type ResultDateProblem } from './lib/resultDateReview';
import { eventDateReport, spansSeveralMeets, type EventDateOutliers, type ResultDateOutliers } from './lib/resultDates';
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
    for (const row of page.page) {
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

async function eventDateGroups(ctx: ActionCtx): Promise<EventDates[]> {
  const merged = new Map<string, EventDates>();
  let cursor: string | null = null;
  for (;;) {
    const page: { groups: EventDates[]; cursor: string; isDone: boolean } = await ctx.runQuery(internal.resultDateChecks.resultDatePage, { cursor });
    for (const group of page.groups) {
      const id = JSON.stringify([group.eventId, group.meet]);
      const into = merged.get(id);
      if (!into) merged.set(id, group);
      else for (const [date, n] of Object.entries(group.dates)) into.dates[date] = (into.dates[date] ?? 0) + n;
    }
    if (page.isDone) return [...merged.values()].sort((a, b) => compareBytes(a.eventId, b.eventId) || compareBytes(a.meet, b.meet));
    cursor = page.cursor;
  }
}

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
  handler: async (ctx): Promise<ResultDateProblem[]> => problemsOf(await eventDateGroups(ctx)),
});

export const eventDateOutliers = internalQuery({
  args: { eventId: v.string(), meet: v.string() },
  handler: async (ctx, { eventId, meet }): Promise<EventDateOutliers> => {
    const rows = (
      await readAll(
        ctx.db.query('lifting_results').withIndex('by_event_and_name', (q) => q.eq('eventId', eventId)),
        EVENT_RESULTS_MAX,
        'results of one event',
      )
    )
      .filter((row) => row.meet === meet)
      .map((row) => ({ id: row._id, name: row.name, date: row.date, division: row.age ?? null, total: row.total ?? null }))
      .sort((x, y) => compareBytes(x.name, y.name));
    const stored = (await meetsNamed(ctx, meet, MEETS_OF_ONE_NAME_MAX)).map(({ startDate, endDate }) => ({ startDate, endDate }));
    return eventDateReport(eventId, meet, rows, stored);
  },
});

async function outliersOf(ctx: ActionCtx, groups: readonly EventDates[]): Promise<ResultDateOutliers> {
  const found: ResultDateOutliers = { events: [], unread: [] };
  for (const { eventId, meet, dates } of groups) {
    if (!spansSeveralMeets(dates)) continue;
    try {
      const event: EventDateOutliers = await ctx.runQuery(internal.resultDateChecks.eventDateOutliers, { eventId, meet });
      if (event.clusters.length > 0 || event.unreadable.length > 0) found.events.push(event);
    } catch (error) {
      found.unread.push({ eventId, meet, error: errorMessage(error) });
    }
  }
  return found;
}

export const resultDateOutliers = internalAction({
  args: {},
  handler: async (ctx): Promise<ResultDateOutliers> => await outliersOf(ctx, await eventDateGroups(ctx)),
});

export const health = internalAction({
  args: {},
  handler: async (ctx): Promise<{ outliers: number; problems: number }> => {
    const groups = await eventDateGroups(ctx);
    const found = await outliersOf(ctx, groups);
    const problems = problemsOf(groups);
    const { failures, cleared } = reviewResultDates(found, problems, ACCEPTED_RESULT_DATES);
    logInLines('result-date-health: fixed since the accepted list was written; trim ACCEPTED_RESULT_DATES', cleared);
    if (failures.length > 0) {
      throw sourcesFailed(
        `result-date-health: ${failures.length} result-date findings need review (npx convex run resultDateChecks:resultDateOutliers, then resultMatches:resultDateMatches; see docs/backend.md)`,
        failures,
      );
    }
    return { outliers: found.events.length, problems: problems.length };
  },
});
