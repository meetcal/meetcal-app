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
