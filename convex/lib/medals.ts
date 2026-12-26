import type { Doc } from '../_generated/dataModel';
import { groupBy } from './groupBy';
import { itemAt } from './json';
import { normalizeName } from './names';
import { normalizeGender } from './normalize';
import { isPlausibleResult } from './plausible';
import { compareCollated } from './sort';
import { clubKey } from './clubs';
import { rosterPersonKey } from './lifterKeys';
import { bareWeightClass, classNamedIn } from './weightClass';

export type RankedResult = Pick<
  Doc<'lifting_results'>,
  'date' | 'bodyWeight' | 'snatch1' | 'snatch2' | 'snatch3' | 'snatchBest' | 'cj1' | 'cj2' | 'cj3' | 'cjBest' | 'total'
>;

export type RosterEntry = Pick<Doc<'athletes'>, 'name' | 'gender' | 'weightClass' | 'club'> & { memberId?: string; wso?: string };

export function rosterEntryFor<T extends RosterEntry>(entries: readonly T[], age?: string): T | undefined {
  if (entries.length <= 1) return entries[0];
  const weightClass = age === undefined ? null : classNamedIn(age, 'atTheEnd');
  const inClass = weightClass === null ? [] : entries.filter((entry) => bareWeightClass(entry.weightClass) === weightClass);
  const candidates = inClass.length > 0 ? inClass : entries;
  const people = new Set(candidates.map((entry) =>
    JSON.stringify([rosterPersonKey(entry), clubKey(entry.club), normalizeName(entry.wso ?? ''), normalizeGender(entry.gender)])));
  return people.size === 1 ? candidates[0] : undefined;
}

type RankedLift = 'snatch' | 'cj' | 'total';

export type Placing = number | null;

export type Placings = [snatch: Placing, cj: Placing, total: Placing];

export type Medal = 'gold' | 'silver' | 'bronze';

type LiftKey = readonly [lift: number, ...tieBreaks: number[]];

const BODY_WEIGHT_TIE_BREAK_BEFORE = '2017-01-01';

export const inRosterOrder = (a: Omit<RosterEntry, 'gender'>, b: Omit<RosterEntry, 'gender'>): number =>
  compareCollated(a.name, b.name) || compareCollated(a.weightClass, b.weightClass) || compareCollated(a.club, b.club);

export const divisionNamesItsClass = (division: string | undefined): boolean => division !== undefined && classNamedIn(division, 'atTheEnd') !== null;

export function medalGroupOf(division: string | undefined, entry: Pick<RosterEntry, 'gender' | 'weightClass'> | undefined): string | null {
  const named = normalizeName(division ?? '');
  if (divisionNamesItsClass(division)) return named;
  return entry ? `${normalizeGender(entry.gender)}\u0000${entry.weightClass}\u0000${named}` : null;
}

function attemptOf(best: number, attempts: readonly (number | undefined)[]): number {
  const index = best > 0 ? attempts.indexOf(best) : -1;
  return index === -1 ? 4 : index + 1;
}

export function liftKey(row: RankedResult, lift: RankedLift): LiftKey {
  const snatch = row.snatchBest ?? 0;
  const cj = row.cjBest ?? 0;
  const [value, bar, attempt] =
    lift === 'snatch'
      ? [snatch, snatch, attemptOf(snatch, [row.snatch1, row.snatch2, row.snatch3])]
      : [lift === 'cj' ? cj : (row.total ?? 0), cj, attemptOf(cj, [row.cj1, row.cj2, row.cj3])];
  if (row.date >= BODY_WEIGHT_TIE_BREAK_BEFORE) return [value, bar, attempt];
  const bodyWeight = row.bodyWeight !== undefined && row.bodyWeight > 0 ? row.bodyWeight : Infinity;
  return [value, bodyWeight, bar, attempt];
}

function ranksAhead(a: LiftKey, b: LiftKey): boolean {
  if (a[0] !== b[0]) return a[0] > b[0];
  for (let i = 1; i < Math.min(a.length, b.length); i += 1) {
    const [mine, theirs] = [itemAt(a, i), itemAt(b, i)];
    if (mine !== theirs) return mine < theirs;
  }
  return false;
}

export function rankOf(value: LiftKey, group: readonly LiftKey[]): Placing {
  if (!(value[0] > 0)) return null;
  let better = 0;
  for (const other of group) if (ranksAhead(other, value)) better += 1;
  return better + 1;
}

function isBetterResult(row: RankedResult, current: RankedResult): boolean {
  const [plausible, currentPlausible] = [isPlausibleResult(row), isPlausibleResult(current)];
  if (plausible !== currentPlausible) return plausible;
  const [total, currentTotal] = [row.total ?? 0, current.total ?? 0];
  if (total !== currentTotal) return total > currentTotal;
  if (row.date !== current.date) return row.date > current.date;
  return !ranksAhead(liftKey(current, 'total'), liftKey(row, 'total'));
}

export function bestRowOf<Row>(rows: readonly Row[], resultOf: (row: Row) => RankedResult): Row {
  return rows.reduce((best, row) => (isBetterResult(resultOf(row), resultOf(best)) ? row : best));
}

export type PlacedLifter<Row> = { lifter: string; group: string; row: Row; placings: Placings };

export function placeLifters<Row>(
  rows: readonly Row[],
  { groupOf, lifterOf, resultOf }: { groupOf: (row: Row) => string | null; lifterOf: (row: Row) => string; resultOf: (row: Row) => RankedResult },
): PlacedLifter<Row>[] {
  const placed: PlacedLifter<Row>[] = [];
  for (const [group, entered] of groupBy(rows.filter((row) => isPlausibleResult(resultOf(row))), groupOf)) {
    if (group === null) continue;
    const best = [...groupBy(entered, lifterOf)].map(([lifter, own]) => {
      const row = bestRowOf(own, resultOf);
      const result = resultOf(row);
      return { lifter, row, snatch: liftKey(result, 'snatch'), cj: liftKey(result, 'cj'), total: liftKey(result, 'total') };
    });
    const [snatches, cjs, totals] = [best.map(({ snatch }) => snatch), best.map(({ cj }) => cj), best.map(({ total }) => total)];
    for (const { lifter, row, snatch, cj, total } of best) {
      placed.push({ lifter, group, row, placings: [rankOf(snatch, snatches), rankOf(cj, cjs), rankOf(total, totals)] });
    }
  }
  return placed;
}

export function medalFor(placing: Placing): Medal | null {
  return placing === 1 ? 'gold' : placing === 2 ? 'silver' : placing === 3 ? 'bronze' : null;
}

export type MedalCounts = Record<Medal, number>;

export function countMedals(placings: Iterable<Placing>): MedalCounts {
  const counts: MedalCounts = { gold: 0, silver: 0, bronze: 0 };
  for (const placing of placings) {
    const medal = medalFor(placing);
    if (medal !== null) counts[medal] += 1;
  }
  return counts;
}
