import { countMedals, divisionNamesItsClass, inRosterOrder, medalGroupOf, placeLifters, type MedalCounts, type RankedResult, type RosterEntry } from './medals';
import { groupBy } from './groupBy';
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

const yearOf = (row: ApiLiftingResult) => row.date.slice(0, 4);

function firstEntryOfEachName(roster: readonly RosterEntry[]): Map<string, RosterEntry> {
  const entries = new Map<string, RosterEntry>();
  for (const entry of [...roster].sort(inRosterOrder)) {
    const key = normalizeName(entry.name);
    if (!entries.has(key)) entries.set(key, entry);
  }
  return entries;
}

export function editionMedals(rows: readonly ApiLiftingResult[], roster: readonly RosterEntry[], members: readonly string[]): EditionMedals[] {
  const memberKeys = new Set(members.map(normalizeName));
  const entries = firstEntryOfEachName(roster);
  const groupOf = (row: ApiLiftingResult) => {
    const group = medalGroupOf(row.age, entries.get(normalizeName(row.name)));
    return group === null ? null : JSON.stringify([normalizeName(row.meet), group]);
  };
  return [...groupBy(rows, yearOf)]
    .sort(([a], [b]) => compareBytes(a, b))
    .map(([year, edition]) => {
      const placed = placeLifters(edition, { groupOf, lifterOf: countedRowKey, resultOf: rankedResultOf });
      const ofMembers = placed.filter(({ row }) => memberKeys.has(normalizeName(row.name)));
      return { year, ...countMedals(ofMembers.map(({ placings }) => placings[2])) };
    });
}
