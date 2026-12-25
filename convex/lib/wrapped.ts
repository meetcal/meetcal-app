import { itemAt } from './json';
import type { ApiLiftingResult } from './results';
import { daysBetween } from './dates';
import { newestSpellingByAthlete, normalizeName } from './names';
import { isPlausibleResult } from './plausible';

export type WrappedStats = {
  totalWeightLifted: number;
  totalMeets: number;
  makePercentage: number;
  bestSnatch: number;
  bestCleanJerk: number;
  bestTotal: number;
  averageTotal: number;
  topMeet: string | null;
  improvementFromFirst: number | null;
  longestMakeStreak: number;
  favoriteAttempt: 1 | 2 | 3 | null;
  yearRank: 'Consistency King' | 'Heavy Hitter' | 'Meet Regular' | 'Rising Star';
};

export type WrappedAnswer =
  | { kind: 'athlete'; name: string; stats: WrappedStats }
  | { kind: 'ambiguous'; names: string[]; truncated: boolean }
  | { kind: 'narrow' }
  | { kind: 'tooManyResults'; name: string }
  | { kind: 'none'; suggestions: string[] };

export const MAX_WRAPPED_NAME_CHOICES = 8;

export const MEET_EDITION_SPAN_DAYS = 10;

const wasTaken = (attempt: number | null | undefined): attempt is number => typeof attempt === 'number' && attempt !== 0;
const wasMade = (attempt: number | null | undefined): attempt is number => typeof attempt === 'number' && attempt > 0;

export type LiftedRow = Pick<
  ApiLiftingResult,
  'meet' | 'date' | 'snatch1' | 'snatch2' | 'snatch3' | 'snatch_best' | 'cj1' | 'cj2' | 'cj3' | 'cj_best' | 'total'
>;

const attemptsOf = (row: LiftedRow) => [row.snatch1, row.snatch2, row.snatch3, row.cj1, row.cj2, row.cj3];
const meetKey = (meet: string) => meet.trim().toLowerCase();

function withinOneEdition(a: string, b: string): boolean {
  return daysBetween(a, b) <= MEET_EDITION_SPAN_DAYS;
}

export const numbersLifted = (row: LiftedRow): string => JSON.stringify([...attemptsOf(row), row.total]);

export function distinctLifts<Row extends LiftedRow>(rows: readonly Row[]): Row[] {
  const keptBySignature = new Map<string, Row[]>();
  const kept: Row[] = [];
  for (const row of rows) {
    const signature = numbersLifted(row);
    const sameNumbers = keptBySignature.get(signature) ?? [];
    const duplicate = sameNumbers.some(
      (other) => other.date === row.date || (meetKey(other.meet) === meetKey(row.meet) && withinOneEdition(other.date, row.date)),
    );
    if (duplicate) continue;
    sameNumbers.push(row);
    keptBySignature.set(signature, sameNumbers);
    kept.push(row);
  }
  return kept;
}

export function isCounted(row: LiftedRow): boolean {
  return isPlausibleResult({
    snatch1: row.snatch1,
    snatch2: row.snatch2,
    snatch3: row.snatch3,
    snatchBest: row.snatch_best,
    cj1: row.cj1,
    cj2: row.cj2,
    cj3: row.cj3,
    cjBest: row.cj_best,
    total: row.total,
  });
}

export const tookAnyAttempt = (rows: readonly LiftedRow[]): boolean => rows.some((row) => attemptsOf(row).some(wasTaken));

function meetEditions(rows: readonly LiftedRow[]): string[] {
  const firstDays = new Map<string, string[]>();
  return rows.map((row) => {
    const name = meetKey(row.meet);
    const editions = firstDays.get(name) ?? [];
    let edition = editions.find((first) => withinOneEdition(first, row.date));
    if (edition === undefined) {
      edition = row.date;
      editions.push(edition);
      firstDays.set(name, editions);
    }
    return `${name}|${edition}`;
  });
}

export const countedLifts = <Row extends LiftedRow>(rows: readonly Row[]): Row[] => distinctLifts(rows.filter(isCounted));

export const wrappedStats = (rows: readonly LiftedRow[]): WrappedStats => liftStats(countedLifts(rows));

export function liftStats(lifts: readonly LiftedRow[]): WrappedStats {
  const editions = meetEditions(lifts);
  const meetNames = new Map<string, string>();
  let totalWeight = 0;
  let taken = 0;
  let made = 0;
  let bestSnatch = 0;
  let bestCleanJerk = 0;
  let bestTotal = 0;
  let totalSum = 0;
  let totals = 0;
  let streak = 0;
  let longestStreak = 0;
  const meetTotals = new Map<string, number>();
  const madeByAttempt = [0, 0, 0];

  lifts.forEach((row, index) => {
    const edition = itemAt(editions, index);
    if (!meetNames.has(edition)) meetNames.set(edition, row.meet);
    attemptsOf(row).forEach((attempt, slot) => {
      if (!wasTaken(attempt)) return;
      taken++;
      if (wasMade(attempt)) {
        totalWeight += attempt;
        made++;
        madeByAttempt[slot % 3] = (madeByAttempt[slot % 3] ?? 0) + 1;
        streak++;
        longestStreak = Math.max(longestStreak, streak);
      } else {
        streak = 0;
      }
    });
    if (row.snatch_best) bestSnatch = Math.max(bestSnatch, row.snatch_best);
    if (row.cj_best) bestCleanJerk = Math.max(bestCleanJerk, row.cj_best);
    if (row.total) {
      bestTotal = Math.max(bestTotal, row.total);
      totalSum += row.total;
      totals++;
      meetTotals.set(edition, Math.max(meetTotals.get(edition) ?? 0, row.total));
    }
  });

  const makePercentage = taken > 0 ? (made / taken) * 100 : 0;
  let topEdition: string | null = null;
  for (const [edition, total] of meetTotals) if (topEdition === null || total >= (meetTotals.get(topEdition) ?? 0)) topEdition = edition;
  const topMeet = topEdition === null ? null : (meetNames.get(topEdition) ?? null);
  const meetBests = [...meetTotals.values()].filter((total) => total > 0);
  const [firstBest, lastBest] = [meetBests[0], meetBests[meetBests.length - 1]];
  const improvementFromFirst = meetBests.length >= 2 && firstBest !== undefined && lastBest !== undefined ? lastBest - firstBest : null;

  const ATTEMPT_NUMBERS: readonly (1 | 2 | 3 | undefined)[] = [1, 2, 3];
  let favoriteAttempt: WrappedStats['favoriteAttempt'] = null;
  let favoriteMakes = 0;
  madeByAttempt.forEach((count, index) => {
    const attempt = ATTEMPT_NUMBERS[index];
    if (attempt !== undefined && count > favoriteMakes) {
      favoriteAttempt = attempt;
      favoriteMakes = count;
    }
  });

  let yearRank: WrappedStats['yearRank'] = 'Rising Star';
  if (makePercentage >= 90) yearRank = 'Consistency King';
  else if (bestTotal >= 300) yearRank = 'Heavy Hitter';
  else if (lifts.length >= 5) yearRank = 'Meet Regular';

  return {
    totalWeightLifted: totalWeight,
    totalMeets: new Set(editions).size,
    makePercentage,
    bestSnatch,
    bestCleanJerk,
    bestTotal,
    averageTotal: totals > 0 ? totalSum / totals : 0,
    topMeet,
    improvementFromFirst,
    longestMakeStreak: longestStreak,
    favoriteAttempt,
    yearRank,
  };
}

export type WrappedSearch = { matched_name: string | null; suggestions: string[]; results: ApiLiftingResult[]; truncated: boolean };

export const inDateOrder = <Row extends { date: string }>(rows: readonly Row[]): Row[] => [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

export function selectWrapped(search: WrappedSearch): WrappedAnswer {
  const rows = search.results;
  const none = (): WrappedAnswer => (search.truncated ? { kind: 'narrow' } : { kind: 'none', suggestions: search.suggestions });
  if (rows.length === 0) return none();

  if (search.matched_name !== null) {
    const name = search.matched_name;
    if (search.truncated) return { kind: 'tooManyResults', name };
    return { kind: 'athlete', name, stats: wrappedStats(inDateOrder(rows)) };
  }

  const athletes = newestSpellingByAthlete(rows);
  if (athletes.size === 0) return none();
  const [only] = [...athletes];
  if (athletes.size === 1 && !search.truncated && only !== undefined) {
    const [key, name] = only;
    return { kind: 'athlete', name, stats: wrappedStats(inDateOrder(rows.filter((row) => normalizeName(row.name) === key))) };
  }
  const names = [...athletes.values()].sort((a, b) => a.localeCompare(b)).slice(0, MAX_WRAPPED_NAME_CHOICES);
  return { kind: 'ambiguous', names, truncated: search.truncated || athletes.size > MAX_WRAPPED_NAME_CHOICES };
}
