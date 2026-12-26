import type { Doc } from '../_generated/dataModel';
import { groupBy } from './groupBy';
import { itemAt } from './json';
import { normalizeName } from './names';
import { normalizeGender } from './normalize';
import { isPlausibleResult } from './plausible';
import { compareCollated } from './sort';
import { clubKey } from './clubs';
import { rosterPersonKey } from './lifterEntries';
import { hasNoMemberId } from './memberIds';
import { bareWeightClass, classNamedIn } from './weightClass';

export type RankedResult = Pick<
  Doc<'lifting_results'>,
  'date' | 'bodyWeight' | 'snatch1' | 'snatch2' | 'snatch3' | 'snatchBest' | 'cj1' | 'cj2' | 'cj3' | 'cjBest' | 'total'
>;

export type RosterEntry = Pick<Doc<'athletes'>, 'name' | 'gender' | 'weightClass' | 'club'> & { memberId?: string; wso?: string };

function entriesInClasses<T extends RosterEntry>(entries: readonly T[], divisions: readonly string[]): readonly T[] {
  const classes = new Set(divisions.map((division) => classNamedIn(division, 'atTheEnd')).filter((named) => named !== null));
  const inClass = entries.filter((entry) => classes.has(bareWeightClass(entry.weightClass)));
  return inClass.length > 0 ? inClass : entries;
}

export type GroupKind = 'club' | 'wso';

const GROUP_KEYS: Record<GroupKind, (entry: RosterEntry) => string> = {
  club: (entry) => clubKey(entry.club),
  wso: (entry) => normalizeName(entry.wso ?? ''),
};

export const groupKeyOf = (entry: RosterEntry, kind: GroupKind): string => GROUP_KEYS[kind](entry);

const areAlike = <T>(entries: readonly T[], identityOf: (entry: T) => string): boolean => new Set(entries.map(identityOf)).size === 1;

export const areInOneGroup = (entries: readonly RosterEntry[], kind: GroupKind): boolean => areAlike(entries, GROUP_KEYS[kind]);

const personEntered = (entry: RosterEntry) => JSON.stringify([rosterPersonKey(entry), GROUP_KEYS.club(entry), GROUP_KEYS.wso(entry), normalizeGender(entry.gender)]);

const classEntered = ({ gender, weightClass }: RosterEntry) => JSON.stringify([normalizeGender(gender), weightClass]);

export function classEntryFor<T extends RosterEntry>(entries: readonly T[], divisions: readonly string[]): T | undefined {
  const candidates = entriesInClasses(entries, divisions);
  return areAlike(candidates, personEntered) || areAlike(candidates, classEntered) ? candidates[0] : undefined;
}

export type Credit<T> = { athlete: T; onlyCredits?: GroupKind };

const isOneMember = (entries: readonly RosterEntry[]): boolean => entries.every(({ memberId }) => memberId && !hasNoMemberId(memberId)) && areAlike(entries, rosterPersonKey);

export function creditsFor<T extends RosterEntry>(entries: readonly T[], divisions: readonly string[], areOfOneLifter: boolean): Credit<T>[] {
  const candidates = entriesInClasses(entries, divisions);
  if (areOfOneLifter || isOneMember(candidates)) {
    return [...groupBy(candidates, (entry) => JSON.stringify([GROUP_KEYS.club(entry), GROUP_KEYS.wso(entry)])).values()].flatMap(([athlete]) => (athlete ? [{ athlete }] : []));
  }
  const [athlete] = candidates;
  if (!athlete) return [];
  const isInOne = { club: areInOneGroup(candidates, 'club'), wso: areInOneGroup(candidates, 'wso') };
  if (isInOne.club) return [isInOne.wso ? { athlete } : { athlete, onlyCredits: 'club' }];
  return isInOne.wso && GROUP_KEYS.wso(athlete) !== '' ? [{ athlete, onlyCredits: 'wso' }] : [];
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

export function onlyMedalGroupOf(division: string | undefined, entries: readonly Pick<RosterEntry, 'gender' | 'weightClass'>[]): string | null {
  const [first, ...others] = entries;
  const group = medalGroupOf(division, first);
  return others.every((entry) => medalGroupOf(division, entry) === group) ? group : null;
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

function compareLift(a: LiftKey, b: LiftKey): number {
  if (a[0] !== b[0]) return b[0] - a[0];
  for (let i = 1; i < Math.min(a.length, b.length); i += 1) {
    const [mine, theirs] = [itemAt(a, i), itemAt(b, i)];
    if (mine !== theirs) return mine - theirs;
  }
  return 0;
}

export function rankOf(value: LiftKey, group: readonly LiftKey[]): Placing {
  if (!(value[0] > 0)) return null;
  let better = 0;
  for (const other of group) if (compareLift(other, value) < 0) better += 1;
  return better + 1;
}

export function ranksOf(group: readonly LiftKey[]): Placing[] {
  if (group.some((key) => key.length !== group[0]?.length)) return group.map((key) => rankOf(key, group));
  const sorted = [...group].sort(compareLift);
  const ranks = new Map<LiftKey, number>();
  let rank = 0;
  for (const [index, key] of sorted.entries()) {
    if (!(key[0] > 0)) break;
    if (index === 0 || compareLift(itemAt(sorted, index - 1), key) !== 0) rank = index + 1;
    ranks.set(key, rank);
  }
  return group.map((key) => ranks.get(key) ?? null);
}

function isBetterResult(row: RankedResult, current: RankedResult): boolean {
  const [plausible, currentPlausible] = [isPlausibleResult(row), isPlausibleResult(current)];
  if (plausible !== currentPlausible) return plausible;
  const [total, currentTotal] = [row.total ?? 0, current.total ?? 0];
  if (total !== currentTotal) return total > currentTotal;
  if (row.date !== current.date) return row.date > current.date;
  return compareLift(liftKey(current, 'total'), liftKey(row, 'total')) >= 0;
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
    const places = (lift: RankedLift) => ranksOf(best.map((entry) => entry[lift]));
    const snatches = places('snatch');
    const jerks = places('cj');
    const totals = places('total');
    for (const [index, { lifter, row }] of best.entries()) {
      placed.push({ lifter, group, row, placings: [itemAt(snatches, index), itemAt(jerks, index), itemAt(totals, index)] });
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
