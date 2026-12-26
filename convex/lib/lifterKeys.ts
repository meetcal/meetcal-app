import { normalizeName } from './names';
import { groupBy } from './groupBy';

export type LifterKey = string;

export type CountedRow = { lifter_id?: string; sole_lifter_id?: string; matched_to_name?: true };

const lifterKeyOf = (lifterId: string): LifterKey => `lifter:${lifterId}`;

const unlinkedKeyOf = (nameKey: string): LifterKey => `name:${nameKey}`;

export const countedLifterOf = (row: CountedRow): string | null => row.lifter_id ?? row.sole_lifter_id ?? null;

export type HistoryMatch = string | { unclaimedFor: string };

export function matchesHistory(row: CountedRow, match: HistoryMatch): boolean {
  if (typeof match === 'string') return row.lifter_id === match;
  return !row.matched_to_name && (countedLifterOf(row) ?? match.unclaimedFor) === match.unclaimedFor;
}

export const countedKey = (lifterId: string | null, nameKey: string): LifterKey => (lifterId === null ? unlinkedKeyOf(nameKey) : lifterKeyOf(lifterId));

export const countedRowKey = (row: CountedRow & { name: string }): LifterKey => countedKey(countedLifterOf(row), normalizeName(row.name));

export function countedLifters(rows: Iterable<CountedRow>): Set<string> {
  const lifters = new Set<string>();
  for (const row of rows) {
    const lifter = countedLifterOf(row);
    if (lifter !== null) lifters.add(lifter);
  }
  return lifters;
}

const holdsAnUnknownPerson = (rows: readonly CountedRow[]): boolean => rows.some((row) => row.matched_to_name);

const peopleCounted = (rows: readonly CountedRow[]): number => countedLifters(rows).size + (holdsAnUnknownPerson(rows) ? 1 : 0);

export const hasNamesakes = (rows: readonly CountedRow[]): boolean => peopleCounted(rows) > 1;

export function soleLifter(history: readonly CountedRow[]): string | null {
  const [only] = countedLifters(history);
  return only !== undefined && peopleCounted(history) === 1 ? only : null;
}

export function countedHistory<Row extends CountedRow>(history: readonly Row[], match: HistoryMatch): Row[] {
  if (typeof match !== 'string') return history.filter((row) => matchesHistory(row, match));
  const unlinkedOwner = soleLifter(history) === match ? match : null;
  return history.filter((row) => (countedLifterOf(row) ?? unlinkedOwner) === match);
}

export function soleLiftersAmong(rows: Iterable<CountedRow & { name: string }>): Map<string, string> {
  const sole = new Map<string, string>();
  for (const [nameKey, named] of groupBy(rows, (row) => normalizeName(row.name))) {
    const only = soleLifter(named);
    if (only !== null) sole.set(nameKey, only);
  }
  return sole;
}
