import { v } from 'convex/values';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { internalAction, internalQuery, type ActionCtx } from './_generated/server';
import { sameResultEntry } from './ingest';
import { readAll } from './lib/boundedRead';
import { chunks } from './lib/concurrency';
import { isoDaysAfter } from './lib/dates';
import { foldDivision, SOURCE_DATE_TOLERANCE_DAYS } from './lib/lifters';
import { duplicateMeet, MAX_MEET_CANDIDATES, meetCandidates, type ClusterMatches, type MeetMatch, type ResultDateOutliers } from './lib/resultDates';
import { isDatedResult, listedInSource } from './lib/results';
import { RESULT_COLUMNS } from './lib/shrinkGuard';
import { attempting, computing, runHandler } from './lib/effects';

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
          .filter((other) => listedInSource(other) && isDatedResult(other.date) && (other.eventId !== row.eventId || other.meet !== row.meet))
          .map((other) => ({ id: other._id, eventId: other.eventId, meet: other.meet, date: other.date, sameResult: isSameResult(row, other) })),
      );
    }
    return answer;
  },
});

type FoundMatches = { clusters: ClusterMatches[]; unread: ResultDateOutliers['unread'] };

const matchesOf = Effect.fnUntraced(function* (ctx: Pick<ActionCtx, 'runQuery'>, ids: readonly Id<'lifting_results'>[]) {
  const matchesPerRow: MeetMatch[][] = [];
  for (const batch of chunks(ids, MATCH_BATCH)) matchesPerRow.push(...(yield* attempting(() => ctx.runQuery(internal.resultMatches.rowMatches, { ids: batch }))));
  return matchesPerRow;
});

const matchClusters = Effect.fnUntraced(function* (ctx: Pick<ActionCtx, 'runAction' | 'runQuery'>) {
  const outliers: ResultDateOutliers = yield* attempting(() => ctx.runAction(internal.resultDateChecks.resultDateOutliers, {}));
  const misfiled = new Set(outliers.events.flatMap((event) => event.clusters.flatMap((cluster) => cluster.results.map((result) => result.id))));
  const unchecked = new Set(outliers.unread.map(({ eventId, meet }) => JSON.stringify([eventId, meet])));
  const trusted = (match: MeetMatch) => !misfiled.has(match.id) && !unchecked.has(JSON.stringify([match.eventId, match.meet]));
  const clusters: ClusterMatches[] = [];
  const unread = [...outliers.unread];
  for (const { eventId, meet, meetDates, clusters: found } of outliers.events) {
    for (const { first, last, results } of found) {
      const ids = results.map((result) => result.id);
      const read = yield* matchesOf(ctx, ids).pipe(
        Effect.flatMap((matchesPerRow) =>
          computing(() => {
            const candidates = meetCandidates(matchesPerRow, trusted);
            return { duplicateOf: duplicateMeet(ids.length, candidates), candidates: candidates.slice(0, MAX_MEET_CANDIDATES) };
          }),
        ),
        Effect.result,
      );
      if (Result.isFailure(read)) unread.push({ eventId, meet, error: `cluster ${first}..${last}: ${read.failure.message}` });
      else clusters.push({ eventId, meet, first, last, rows: ids.length, anchored: meetDates !== null, ...read.success, ids });
    }
  }
  return { clusters, unread };
});

export const resultDateMatches = internalAction({
  args: {},
  handler: (ctx): Promise<FoundMatches> => runHandler(matchClusters(ctx)),
});
