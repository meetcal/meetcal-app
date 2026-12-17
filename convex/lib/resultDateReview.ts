import type { SourceFailure } from './cronAlerts';
import type { EventDateOutliers, ResultDateOutliers } from './resultDates';

export type ResultDateProblem = { eventId: string; meet: string; rows: number; dates: number; first: string; last: string };

export type AcceptedOutlier = { eventId: string; meet: string; flaggedRows: number };

export type AcceptedProblem = { eventId: string; meet: string; dates: number; rows: number };

export type AcceptedResultDates = { outliers: readonly AcceptedOutlier[]; problems: readonly AcceptedProblem[] };

export type ResultDateReview = { failures: SourceFailure[]; cleared: string[] };

export const resultDateSource = (eventId: string, meet: string) => `result dates: ${eventId} ${meet}`;

const eventKey = (entry: { eventId: string; meet: string }) => JSON.stringify([entry.eventId, entry.meet]);

export function flaggedRows(event: EventDateOutliers): number {
  return event.clusters.reduce((sum, cluster) => sum + cluster.results.length, 0) + event.unreadable.length;
}

function flaggedSpan(event: EventDateOutliers): string {
  const dates = [...event.clusters.flatMap((cluster) => [cluster.first, cluster.last]), ...event.unreadable.map((row) => row.date)].sort();
  return dates.length === 0 ? 'no dates' : `${dates[0]} to ${dates[dates.length - 1]}`;
}

function reviewOutliers(found: ResultDateOutliers, accepted: readonly AcceptedOutlier[]): ResultDateReview {
  const known = new Map(accepted.map((entry) => [eventKey(entry), entry]));
  const failures: SourceFailure[] = found.unread.map(({ eventId, meet, error }) => ({ source: resultDateSource(eventId, meet), error: `could not be checked: ${error}` }));
  const cleared: string[] = [];
  const seen = new Set<string>();
  for (const event of found.events) {
    seen.add(eventKey(event));
    const flagged = flaggedRows(event);
    const entry = known.get(eventKey(event));
    const source = resultDateSource(event.eventId, event.meet);
    if (entry === undefined) failures.push({ source, error: `${flagged} results dated away from the meet (${flaggedSpan(event)}), not in the accepted list` });
    else if (flagged > entry.flaggedRows) failures.push({ source, error: `results dated away from the meet grew from ${entry.flaggedRows} to ${flagged} (${flaggedSpan(event)})` });
    else if (flagged < entry.flaggedRows) cleared.push(`${source}: results dated away from the meet fell from ${entry.flaggedRows} to ${flagged}`);
  }
  const unreadKeys = new Set(found.unread.map(eventKey));
  for (const entry of accepted) {
    if (!seen.has(eventKey(entry)) && !unreadKeys.has(eventKey(entry))) cleared.push(`${resultDateSource(entry.eventId, entry.meet)}: no longer dated away from the meet`);
  }
  return { failures, cleared };
}

function reviewProblems(problems: readonly ResultDateProblem[], accepted: readonly AcceptedProblem[]): ResultDateReview {
  const known = new Map(accepted.map((entry) => [eventKey(entry), entry]));
  const failures: SourceFailure[] = [];
  const cleared: string[] = [];
  const seen = new Set<string>();
  for (const problem of problems) {
    seen.add(eventKey(problem));
    const entry = known.get(eventKey(problem));
    const source = resultDateSource(problem.eventId, problem.meet);
    const shape = `${problem.rows} results on ${problem.dates} dates, ${problem.first} to ${problem.last}`;
    if (entry === undefined) failures.push({ source, error: `about one date per lifter (${shape}), not in the accepted list` });
    else if (problem.dates > entry.dates || problem.rows > entry.rows) {
      failures.push({ source, error: `about one date per lifter grew from ${entry.rows} results on ${entry.dates} dates to ${shape}` });
    } else if (problem.dates < entry.dates || problem.rows < entry.rows) cleared.push(`${source}: about one date per lifter fell to ${shape}`);
  }
  for (const entry of accepted) {
    if (!seen.has(eventKey(entry))) cleared.push(`${resultDateSource(entry.eventId, entry.meet)}: no longer about one date per lifter`);
  }
  return { failures, cleared };
}

export function reviewResultDates(found: ResultDateOutliers, problems: readonly ResultDateProblem[], accepted: AcceptedResultDates): ResultDateReview {
  const outliers = reviewOutliers(found, accepted.outliers);
  const perLifter = reviewProblems(problems, accepted.problems);
  return { failures: [...outliers.failures, ...perLifter.failures], cleared: [...outliers.cleared, ...perLifter.cleared] };
}
