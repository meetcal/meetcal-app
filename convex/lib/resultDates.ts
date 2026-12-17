import type { Id } from '../_generated/dataModel';
import { daysBetween, isoDaysAfter } from './dates';
import { SAME_MEET_TOLERANCE_DAYS } from './lifters';
import { isDatedResult, UNDATED_RESULT_DATE } from './results';
import { compareBytes } from './sort';
import { isValidIsoDate } from './validation';

export type MeetDates = { startDate: string; endDate: string };

export type DateCluster<T> = { first: string; last: string; results: T[] };

export type OutlierRow = { id: Id<'lifting_results'>; name: string; date: string; division: string | null; total: number | null };

export type EventDateOutliers = {
  eventId: string;
  meet: string;
  rows: number;
  meetDates: MeetDates | null;
  meetRows: number;
  clusters: DateCluster<OutlierRow>[];
  unreadable: OutlierRow[];
};

export type UnreadEvent = { eventId: string; meet: string; error: string };

export type ResultDateOutliers = { events: EventDateOutliers[]; unread: UnreadEvent[] };

export function spansSeveralMeets(dates: Record<string, number>): boolean {
  const dated = Object.keys(dates).filter((date) => date !== UNDATED_RESULT_DATE);
  if (dated.some((date) => !isValidIsoDate(date))) return true;
  const sorted = dated.sort();
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  return first !== undefined && last !== undefined && daysBetween(first, last) > SAME_MEET_TOLERANCE_DAYS;
}

export function isNearMeetDate(date: string, meet: MeetDates | null): boolean {
  if (meet === null || !isDatedResult(date) || !isDatedResult(meet.startDate) || !isDatedResult(meet.endDate)) return false;
  return date >= isoDaysAfter(meet.startDate, -SAME_MEET_TOLERANCE_DAYS) && date <= isoDaysAfter(meet.endDate, SAME_MEET_TOLERANCE_DAYS);
}

export function clusterByDate<T extends { date: string }>(results: readonly T[], gapDays: number): DateCluster<T>[] {
  const clusters: DateCluster<T>[] = [];
  for (const result of results.filter((r) => isDatedResult(r.date)).sort((a, b) => compareBytes(a.date, b.date))) {
    const open = clusters[clusters.length - 1];
    if (open && daysBetween(open.last, result.date) <= gapDays) {
      open.last = result.date;
      open.results.push(result);
    } else clusters.push({ first: result.date, last: result.date, results: [result] });
  }
  return clusters;
}

export const isUnreadableResultDate = (date: string) => date !== UNDATED_RESULT_DATE && !isValidIsoDate(date);

export function eventDateReport(eventId: string, meet: string, rows: readonly OutlierRow[], stored: readonly MeetDates[]): EventDateOutliers {
  const dated = rows.filter((row) => isDatedResult(row.date)).length;
  const holding = stored
    .map((dates) => ({ dates, own: rows.filter((row) => isNearMeetDate(row.date, dates)).length }))
    .reduce<{ dates: MeetDates; own: number } | null>((best, next) => (best === null || next.own > best.own ? next : best), null);
  const meetDates = holding !== null && holding.own * 2 > dated ? holding.dates : null;
  const away = rows.filter((row) => !isNearMeetDate(row.date, meetDates));
  return {
    eventId,
    meet,
    rows: rows.length,
    meetDates,
    meetRows: rows.length - away.length,
    clusters: clusterByDate(away, SAME_MEET_TOLERANCE_DAYS),
    unreadable: away.filter((row) => isUnreadableResultDate(row.date)),
  };
}

export type MeetMatch = { id: Id<'lifting_results'>; eventId: string; meet: string; date: string; sameResult: boolean };

export type MeetCandidate = { eventId: string; meet: string; lifters: number; sameResults: number; trustedSameResults: number };

export type ClusterMatches = {
  eventId: string;
  meet: string;
  first: string;
  last: string;
  rows: number;
  anchored: boolean;
  duplicateOf: { eventId: string; meet: string } | null;
  candidates: MeetCandidate[];
  ids: Id<'lifting_results'>[];
};

export const MAX_MEET_CANDIDATES = 3;

export function meetCandidates(matchesPerRow: readonly (readonly MeetMatch[])[], trusted: (match: MeetMatch) => boolean): MeetCandidate[] {
  const byMeet = new Map<string, MeetCandidate>();
  for (const matches of matchesPerRow) {
    const seen = new Map<string, { eventId: string; meet: string; same: boolean; trustedSame: boolean }>();
    for (const match of matches) {
      const key = JSON.stringify([match.eventId, match.meet]);
      const before = seen.get(key);
      seen.set(key, {
        eventId: match.eventId,
        meet: match.meet,
        same: (before?.same ?? false) || match.sameResult,
        trustedSame: (before?.trustedSame ?? false) || (match.sameResult && trusted(match)),
      });
    }
    for (const [key, { eventId, meet, same, trustedSame }] of seen) {
      const candidate = byMeet.get(key) ?? { eventId, meet, lifters: 0, sameResults: 0, trustedSameResults: 0 };
      byMeet.set(key, {
        ...candidate,
        lifters: candidate.lifters + 1,
        sameResults: candidate.sameResults + (same ? 1 : 0),
        trustedSameResults: candidate.trustedSameResults + (trustedSame ? 1 : 0),
      });
    }
  }
  return [...byMeet.values()].sort(
    (a, b) => b.trustedSameResults - a.trustedSameResults || b.sameResults - a.sameResults || b.lifters - a.lifters || compareBytes(a.eventId, b.eventId),
  );
}

export function duplicateMeet(rows: number, candidates: readonly MeetCandidate[]): { eventId: string; meet: string } | null {
  const holder = candidates.find((candidate) => candidate.trustedSameResults === rows);
  return rows > 0 && holder !== undefined ? { eventId: holder.eventId, meet: holder.meet } : null;
}
