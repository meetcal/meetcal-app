import { countedLifterOf, countedLifters, type CountedRow } from './lifterKeys';
import { normalizeName } from './names';

export function rowsCountedFor<Row extends CountedRow>(rows: readonly Row[], lifter: string | null): Row[] {
  const lifters = countedLifters(lifter === null ? rows : [...rows, { lifter_id: lifter }]);
  return lifters.size <= 1 ? [...rows] : rows.filter((row) => countedLifterOf(row) === lifter);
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
