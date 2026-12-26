import { classEntryFor, countMedals, divisionNamesItsClass, inRosterOrder, medalGroupOf, onlyMedalGroupOf, placeLifters, type MedalCounts, type RankedResult, type RosterEntry } from './medals';
import { groupBy } from './groupBy';
import { yearOf } from './dates';
import { countedKey, countedLifterOf, countedRowKey, soleLiftersAmong } from './lifterKeys';
import { entriesOfLifter } from './lifterEntries';
import { normalizeName } from './names';
import { performanceIndexes } from './performances';
import type { ApiLiftingResult } from './results';
import { compareBytes } from './sort';

export type EditionMedals = { year: string } & MedalCounts;

export function needsRoster(rows: readonly Pick<ApiLiftingResult, 'age'>[]): boolean {
  return rows.some((row) => !divisionNamesItsClass(row.age));
}

export function rankedResultOf(row: ApiLiftingResult): RankedResult {
  return {
    date: row.date,
    bodyWeight: row.body_weight,
    snatch1: row.snatch1,
    snatch2: row.snatch2,
    snatch3: row.snatch3,
    snatchBest: row.snatch_best,
    cj1: row.cj1,
    cj2: row.cj2,
    cj3: row.cj3,
    cjBest: row.cj_best,
    total: row.total,
  };
}

type PerformanceAtMeet = { divisions: string[]; lifter: string | null };

export function performancesAtMeet(rows: readonly ApiLiftingResult[]): Map<ApiLiftingResult, PerformanceAtMeet> {
  const indexes = performanceIndexes(rows);
  const published = groupBy(rows.keys(), (index) => indexes[index]);
  return new Map(
    [...published.values()].flatMap((own) => {
      const settled = own.flatMap((index) => rows[index] ?? []).filter((row) => !row.identity_conflict);
      const lifter = settled.map(countedLifterOf).find((each) => each !== null) ?? null;
      const naming = settled.flatMap(({ age }) => (age !== undefined && divisionNamesItsClass(age) ? [age] : []));
      return own.flatMap((index) => {
        const row = rows[index];
        if (!row) return [];
        const ownDivision = divisionNamesItsClass(row.age) && row.age !== undefined ? [row.age] : null;
        return [[row, { divisions: ownDivision ?? naming, lifter: row.identity_conflict ? null : (countedLifterOf(row) ?? lifter) }] as const];
      });
    }),
  );
}

type EntryAtMeet = { waits: boolean; isUnclear: boolean };

export function groupAtMeet<Entry extends RosterEntry>(
  division: string | undefined,
  entries: readonly Entry[],
  entry: Entry | undefined,
  { waits, isUnclear, lifterOfEntry }: EntryAtMeet & { lifterOfEntry: (entry: Entry) => string | null },
): string | null {
  if (waits) return onlyMedalGroupOf(division, entries);
  if (entry && (!isUnclear || lifterOfEntry(entry) !== null)) return medalGroupOf(division, entry);
  const free = entries.filter((each) => lifterOfEntry(each) === null);
  return onlyMedalGroupOf(division, free.length > 0 ? free : entries);
}

type Entered = RosterEntry & { meet: string; lifter?: string };
type MedalMember = string | { name: string; lifter: string | null };

export function editionMedals(
  rows: readonly ApiLiftingResult[], roster: readonly Entered[], members: readonly MedalMember[],
  dates: { from?: string; to?: string } = {}, rosterMeets: ReadonlyMap<string, string> = new Map(),
): EditionMedals[] {
  const names = new Set<string>();
  const lifters = new Set<string>();
  for (const member of members) {
    if (typeof member === 'string') names.add(normalizeName(member));
    else lifters.add(countedKey(member.lifter, normalizeName(member.name)));
  }
  const entriesOf = groupBy([...roster].sort(inRosterOrder), (entry) => normalizeName(entry.name));
  const lifterOfEntry = (entry: Entered) => entry.lifter ?? null;
  const nameAtMeet = (row: ApiLiftingResult) => JSON.stringify([normalizeName(row.meet), normalizeName(row.name)]);
  return [...groupBy(rows, (row) => yearOf(row.date))]
    .sort(([a], [b]) => compareBytes(a, b))
    .map(([year, edition]) => {
      const sole = soleLiftersAmong(edition);
      const performances = performancesAtMeet(edition);
      const unclearNames = new Set(edition.filter((row) => row.identity_conflict || row.matched_to_name).map(nameAtMeet));
      const lifterOf = (row: ApiLiftingResult) => {
        const lifter = performances.get(row)?.lifter ?? null;
        return lifter === null ? countedRowKey(row) : countedKey(lifter, normalizeName(row.name));
      };
      const groupOf = (row: ApiLiftingResult) => {
        const [key, title] = [normalizeName(row.name), normalizeName(row.meet)];
        const titles = [title, normalizeName(rosterMeets.get(title) ?? '')];
        const entries = (entriesOf.get(key) ?? []).filter((entry) => titles.includes(normalizeName(entry.meet)));
        const isUnclear = unclearNames.has(nameAtMeet(row));
        const { divisions, lifter } = performances.get(row) ?? { divisions: [], lifter: null };
        const own = entriesOfLifter(entries, lifter, isUnclear ? null : (sole.get(key) ?? null), lifterOfEntry, !isUnclear);
        const group = groupAtMeet(row.age, entries, classEntryFor(own, divisions), { waits: row.identity_conflict === true, isUnclear, lifterOfEntry });
        return group === null ? null : JSON.stringify([title, group]);
      };
      const placed = placeLifters(edition, { groupOf, lifterOf: (row) => (row.identity_conflict ? JSON.stringify(row) : lifterOf(row)), resultOf: rankedResultOf });
      const ofMembers = placed.filter(({ row }) =>
        !row.identity_conflict && (dates.from === undefined || row.date >= dates.from) && (dates.to === undefined || row.date <= dates.to)
        && (lifters.has(lifterOf(row)) || names.has(normalizeName(row.name))));
      return { year, ...countMedals(ofMembers.map(({ placings }) => placings[2])) };
    });
}
