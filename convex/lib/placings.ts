import { countMedals, divisionNamesItsClass, inRosterOrder, medalGroupOf, onlyMedalGroupOf, placeLifters, type MedalCounts, type RankedResult, type RosterEntry } from './medals';
import { groupBy } from './groupBy';
import { yearOf } from './dates';
import { countedRowKey } from './lifterKeys';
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

type MeetEntry = RosterEntry & { meet: string };

export function editionMedals(rows: readonly ApiLiftingResult[], roster: readonly MeetEntry[], members: readonly string[], rosterMeets: ReadonlyMap<string, string> = new Map()): EditionMedals[] {
  const memberKeys = new Set(members.map(normalizeName));
  const entriesOf = groupBy([...roster].sort(inRosterOrder), (entry) => normalizeName(entry.name));
  const nameAtMeet = (row: ApiLiftingResult) => JSON.stringify([normalizeName(row.meet), yearOf(row.date), normalizeName(row.name)]);
  const unclearNames = new Set(rows.filter((row) => row.identity_conflict || row.matched_to_name).map(nameAtMeet));
  const groupOf = (row: ApiLiftingResult) => {
    const named = entriesOf.get(normalizeName(row.name)) ?? [];
    const title = normalizeName(row.meet);
    const entries = named.filter((entry) => [title, normalizeName(rosterMeets.get(title) ?? '')].includes(normalizeName(entry.meet)));
    const group = unclearNames.has(nameAtMeet(row)) ? onlyMedalGroupOf(row.age, entries) : medalGroupOf(row.age, entries[0]);
    return group === null ? null : JSON.stringify([normalizeName(row.meet), group]);
  };
  return [...groupBy(rows, (row) => yearOf(row.date))]
    .sort(([a], [b]) => compareBytes(a, b))
    .map(([year, edition]) => {
      const placed = placeLifters(edition, { groupOf, lifterOf: (row) => (row.identity_conflict ? JSON.stringify(row) : countedRowKey(row)), resultOf: rankedResultOf });
      const ofMembers = placed.filter(({ row }) => !row.identity_conflict && memberKeys.has(normalizeName(row.name)));
      return { year, ...countMedals(ofMembers.map(({ placings }) => placings[2])) };
    });
}
