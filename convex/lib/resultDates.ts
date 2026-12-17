import { daysBetween } from './dates';
import { SAME_MEET_TOLERANCE_DAYS } from './lifters';
import { isDatedResult, UNDATED_RESULT_DATE } from './results';
import { isValidIsoDate } from './validation';

export type DateCluster = { first: string; last: string; rows: number };

export function resultDateClusters(dates: Record<string, number>): DateCluster[] {
  const clusters: DateCluster[] = [];
  for (const date of Object.keys(dates).filter(isDatedResult).sort()) {
    const rows = dates[date] ?? 0;
    const open = clusters[clusters.length - 1];
    if (open && daysBetween(open.last, date) <= SAME_MEET_TOLERANCE_DAYS) clusters[clusters.length - 1] = { first: open.first, last: date, rows: open.rows + rows };
    else clusters.push({ first: date, last: date, rows });
  }
  return clusters;
}

export function spansSeveralMeets(dates: Record<string, number>): boolean {
  const dated = Object.keys(dates).filter((date) => date !== UNDATED_RESULT_DATE);
  if (dated.some((date) => !isValidIsoDate(date))) return true;
  const sorted = dated.sort();
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  return first !== undefined && last !== undefined && daysBetween(first, last) > SAME_MEET_TOLERANCE_DAYS;
}

export function mainResultDate(clusters: readonly DateCluster[], meetDate: string | null): string | null {
  if (meetDate !== null && isDatedResult(meetDate)) return meetDate;
  const largest = clusters.reduce<DateCluster | null>((best, cluster) => (best === null || cluster.rows >= best.rows ? cluster : best), null);
  return largest?.last ?? null;
}

export function isOutlierResultDate(date: string, mainDate: string | null): boolean {
  if (date === UNDATED_RESULT_DATE) return false;
  if (!isValidIsoDate(date)) return true;
  return mainDate !== null && daysBetween(date, mainDate) > SAME_MEET_TOLERANCE_DAYS;
}
