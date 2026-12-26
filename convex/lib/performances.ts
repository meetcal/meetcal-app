import { attemptsOf } from './attempts';
import { daysBetween, UNDATED_RESULT_DATE } from './dates';
import { countedKey, countedLifterOf, soleLiftersAmong } from './lifterKeys';
import { normalizeName } from './names';
import type { ApiLiftingResult } from './results';

type LiftFields = 'snatch1' | 'snatch2' | 'snatch3' | 'snatch_best' | 'cj1' | 'cj2' | 'cj3' | 'cj_best' | 'total';
type Identity = 'name' | 'meet' | 'date' | 'lifter_id' | 'sole_lifter_id';
type Performance = Pick<ApiLiftingResult, Identity> & Record<LiftFields, number | null>;
export type LiftedRow = Pick<ApiLiftingResult, Identity | LiftFields>;

const MEET_EDITION_SPAN_DAYS = 10;
export const RESULTS_VIEW_FORMAT = 'performances-v1';

export function withinOneEdition(a: string, b: string): boolean {
  return a === b || daysBetween(a, b) <= MEET_EDITION_SPAN_DAYS;
}

function signature(row: Performance, soleLifters: ReadonlyMap<string, string>): string {
  const nameKey = normalizeName(row.name);
  const owner = countedLifterOf(row) ?? soleLifters.get(nameKey) ?? null;
  return JSON.stringify([countedKey(owner, nameKey), ...attemptsOf(row), row.snatch_best ?? 0, row.cj_best ?? 0, row.total ?? 0]);
}

type Occurrence = { date: string; index: number };

export function performanceIndexes(rows: readonly Performance[]): number[] {
  const byDate = new Map<string, Occurrence>();
  const byMeet = new Map<string, Occurrence>();
  const indexes: number[] = [];
  const soleLifters = soleLiftersAmong(rows.filter((row) => typeof row.name === 'string'));
  const ordered = rows.map((row, index) => ({ row, index })).sort((a, b) => a.row.date < b.row.date ? -1 : a.row.date > b.row.date ? 1 : 0);
  for (const { row, index } of ordered) {
    if (typeof row.name !== 'string' || typeof row.meet !== 'string' || typeof row.date !== 'string') {
      indexes[index] = index;
      continue;
    }
    const key = signature(row, soleLifters);
    const day = JSON.stringify([key, row.date]);
    const meet = JSON.stringify([key, normalizeName(row.meet)]);
    const previous = byMeet.get(meet);
    const dated = row.date !== '' && row.date !== UNDATED_RESULT_DATE;
    const sameMeet = previous && withinOneEdition(previous.date, row.date) ? previous : undefined;
    const occurrence = (dated ? byDate.get(day) : undefined) ?? sameMeet ?? { index, date: row.date };
    if (dated) byDate.set(day, occurrence);
    byMeet.set(meet, occurrence);
    indexes[index] = occurrence.index;
  }
  return indexes;
}

export function distinctLifts<Row extends Performance>(rows: readonly Row[]): Row[] {
  const indexes = performanceIndexes(rows);
  return rows.filter((_row, index) => indexes[index] === index);
}

export function withPerformanceIds(rows: readonly ApiLiftingResult[]): ApiLiftingResult[] {
  const indexes = performanceIndexes(rows);
  const repeated = new Set(indexes.filter((owner, index) => owner !== index));
  return rows.map((row, index) => {
    const id = indexes[index];
    return id !== undefined && repeated.has(id) ? { ...row, performance_id: id } : row;
  });
}
