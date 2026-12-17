import { v } from 'convex/values';
import { internal } from './_generated/api';
import type { Doc } from './_generated/dataModel';
import { internalAction, internalQuery } from './_generated/server';
import { sameResultEntry } from './ingest';
import { readAll } from './lib/boundedRead';
import { chunks } from './lib/concurrency';
import { isoDaysAfter } from './lib/dates';
import { foldDivision, SOURCE_DATE_TOLERANCE_DAYS } from './lib/lifters';
import { duplicateMeet, MAX_MEET_CANDIDATES, meetCandidates, type ClusterMatches, type MeetMatch, type ResultDateOutliers } from './lib/resultDates';
import { isDatedResult } from './lib/results';
import { RESULT_COLUMNS } from './lib/shrinkGuard';
import { errorMessage } from './lib/errors';

const MATCH_BATCH = 200;
const NAME_WINDOW_RESULTS_MAX = 200;

const hasMadeLift = (row: Doc<'lifting_results'>) => RESULT_COLUMNS.some((field) => field !== 'bodyWeight' && (row[field] ?? 0) > 0);

function isSameResult(a: Doc<'lifting_results'>, b: Doc<'lifting_results'>): boolean {
  return hasMadeLift(a) && foldDivision(a.age) === foldDivision(b.age) && sameResultEntry(a, b);
}

export const rowMatches = internalQuery({
  args: { ids: v.array(v.id('lifting_results')) },
  handler: async (ctx, { ids }): Promise<MeetMatch[][]> => {
    if (ids.length > MATCH_BATCH) throw new Error(`at most ${MATCH_BATCH} results a call`);
    const answer: MeetMatch[][] = [];
    for (const id of ids) {
      const row = await ctx.db.get(id);
      const nameKey = row?.nameKey;
      if (!row || !nameKey || !isDatedResult(row.date)) {
        answer.push([]);
        continue;
      }
      const near = await readAll(
        ctx.db
          .query('lifting_results')
          .withIndex('by_nameKey_and_date', (q) =>
            q.eq('nameKey', nameKey).gte('date', isoDaysAfter(row.date, -SOURCE_DATE_TOLERANCE_DAYS)).lte('date', isoDaysAfter(row.date, SOURCE_DATE_TOLERANCE_DAYS)),
          ),
        NAME_WINDOW_RESULTS_MAX,
        'results of one name within a week',
      );
      answer.push(
        near
          .filter((other) => isDatedResult(other.date) && (other.eventId !== row.eventId || other.meet !== row.meet))
          .map((other) => ({ id: other._id, eventId: other.eventId, meet: other.meet, date: other.date, sameResult: isSameResult(row, other) })),
      );
    }
    return answer;
  },
});

export const resultDateMatches = internalAction({
  args: {},
  handler: async (ctx): Promise<{ clusters: ClusterMatches[]; unread: ResultDateOutliers['unread'] }> => {
    const outliers: ResultDateOutliers = await ctx.runAction(internal.migrations.resultDateOutliers, {});
    const misfiled = new Set(outliers.events.flatMap((event) => [...event.clusters.flatMap((cluster) => cluster.results), ...event.unreadable].map((result) => result.id)));
    const unchecked = new Set(outliers.unread.map(({ eventId, meet }) => JSON.stringify([eventId, meet])));
    const trusted = (match: MeetMatch) => !misfiled.has(match.id) && !unchecked.has(JSON.stringify([match.eventId, match.meet]));
    const clusters: ClusterMatches[] = [];
    const unread = [...outliers.unread];
    for (const event of outliers.events) {
      for (const cluster of event.clusters) {
        const ids = cluster.results.map((result) => result.id);
        try {
          const matchesPerRow: MeetMatch[][] = [];
          for (const batch of chunks(ids, MATCH_BATCH)) matchesPerRow.push(...(await ctx.runQuery(internal.resultMatches.rowMatches, { ids: batch })));
          const candidates = meetCandidates(matchesPerRow.map((matches) => matches.filter(trusted)));
          clusters.push({
            eventId: event.eventId,
            meet: event.meet,
            first: cluster.first,
            last: cluster.last,
            rows: ids.length,
            duplicateOf: duplicateMeet(ids.length, candidates),
            candidates: candidates.slice(0, MAX_MEET_CANDIDATES),
            ids,
          });
        } catch (error) {
          unread.push({ eventId: event.eventId, meet: event.meet, error: `cluster ${cluster.first}..${cluster.last}: ${errorMessage(error)}` });
        }
      }
    }
    return { clusters, unread };
  },
});
