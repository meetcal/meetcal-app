import { normalizeName } from './names';
import { groupBy } from './groupBy';

export type LifterKey = string;

export type CountedRow = { lifter_id?: string; sole_lifter_id?: string };

const lifterKeyOf = (lifterId: string): LifterKey => `lifter:${lifterId}`;

const unlinkedKeyOf = (nameKey: string): LifterKey => `name:${nameKey}`;

export const countedLifterOf = (row: CountedRow): string | null => row.lifter_id ?? row.sole_lifter_id ?? null;

export type HistoryMatch = string | { unclaimedFor: string };

export function matchesHistory(row: CountedRow, match: HistoryMatch): boolean {
  if (typeof match === 'string') return row.lifter_id === match;
  return (countedLifterOf(row) ?? match.unclaimedFor) === match.unclaimedFor;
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

export const hasNamesakes = (rows: Iterable<CountedRow>): boolean => countedLifters(rows).size > 1;

export function soleLifter(history: Iterable<CountedRow>): string | null {
  const [only, ...others] = countedLifters(history);
  return only !== undefined && others.length === 0 ? only : null;
}

export function creditedTo<Row extends CountedRow>(history: readonly Row[], entrant: string | null): Row[] {
  if (entrant === null || soleLifter(history) !== entrant) return [...history];
  return history.map((row) => (countedLifterOf(row) === null ? { ...row, sole_lifter_id: entrant } : row));
}

export function rowsCountedFor<Row extends CountedRow>(rows: readonly Row[], lifter: string | null): Row[] {
  const lifters = countedLifters(lifter === null ? rows : [...rows, { lifter_id: lifter }]);
  return lifters.size <= 1 ? [...rows] : rows.filter((row) => countedLifterOf(row) === lifter);
}

export function soleLiftersAmong(rows: Iterable<CountedRow & { name: string }>): Map<string, string> {
  const sole = new Map<string, string>();
  for (const [nameKey, named] of groupBy(rows, (row) => normalizeName(row.name))) {
    const only = soleLifter(named);
    if (only !== null) sole.set(nameKey, only);
  }
  return sole;
}

export const apiRowOf = (row: { name: string; lifterId?: string; soleLifterId?: string }) => ({
  name: row.name,
  ...(row.lifterId === undefined ? {} : { lifter_id: row.lifterId }),
  ...(row.soleLifterId === undefined ? {} : { sole_lifter_id: row.soleLifterId }),
});

export const rosterPersonKey = (entry: { name: string; memberId?: string }): string =>
  entry.memberId ? `member:${entry.memberId}` : `name:${normalizeName(entry.name)}`;

export function entriesOfLifter<Entry>(
  entries: readonly Entry[],
  rowLifter: string | null,
  soleLifter: string | null,
  lifterOfEntry: (entry: Entry) => string | null,
  unlinkedByName: boolean,
): Entry[] {
  const unmatched = entries.filter((entry) => lifterOfEntry(entry) === null);
  if (rowLifter === null) return unmatched.length > 0 || !unlinkedByName ? unmatched : [...entries];
  const own = entries.filter((entry) => lifterOfEntry(entry) === rowLifter);
  if (own.length > 0) return own;
  return rowLifter === soleLifter ? unmatched : [];
}
