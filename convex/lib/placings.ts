import { countMedals, divisionNamesItsClass, inRosterOrder, rosterEntryFor, medalGroupOf, placeLifters, type MedalCounts, type RankedResult, type RosterEntry } from './medals';
import { groupBy } from './groupBy';
import { yearOf } from './dates';
import { countedKey, countedLifterOf, countedRowKey, soleLiftersAmong } from './lifterKeys';
import { entriesOfLifter } from './lifterEntries';
import { normalizeName } from './names';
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

type Entered = RosterEntry & { lifter?: string };
type MedalMember = string | { name: string; lifter: string | null };

export function editionMedals(
  rows: readonly ApiLiftingResult[], roster: readonly Entered[], members: readonly MedalMember[], dates: { from?: string; to?: string } = {},
): EditionMedals[] {
  const names = new Set<string>();
  const lifters = new Set<string>();
  for (const member of members) {
    if (typeof member === 'string') names.add(normalizeName(member));
    else lifters.add(countedKey(member.lifter, normalizeName(member.name)));
  }
  const entries = groupBy([...roster].sort(inRosterOrder), (entry) => normalizeName(entry.name));
  return [...groupBy(rows, (row) => yearOf(row.date))]
    .sort(([a], [b]) => compareBytes(a, b))
    .map(([year, edition]) => {
      const sole = soleLiftersAmong(edition);
      const groupOf = (row: ApiLiftingResult) => {
        const key = normalizeName(row.name);
        const candidates = entriesOfLifter(entries.get(key) ?? [], countedLifterOf(row), sole.get(key) ?? null, (item) => item.lifter ?? null, true);
        const group = medalGroupOf(row.age, rosterEntryFor(candidates, row.age));
        return group === null ? null : JSON.stringify([normalizeName(row.meet), group]);
      };
      const placed = placeLifters(edition, { groupOf, lifterOf: countedRowKey, resultOf: rankedResultOf });
      const ofMembers = placed.filter(({ row }) =>
        (dates.from === undefined || row.date >= dates.from) && (dates.to === undefined || row.date <= dates.to)
        && (lifters.has(countedRowKey(row)) || names.has(normalizeName(row.name))));
      return { year, ...countMedals(ofMembers.map(({ placings }) => placings[2])) };
    });
}
