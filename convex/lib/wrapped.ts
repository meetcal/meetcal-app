import { attemptsOf } from './attempts';
import { itemAt } from './json';
import { FIRST_WRAPPED_YEAR, LAST_WRAPPED_YEAR } from './requestLimits';
import { apiError, requireNonEmpty } from './validation';
import type { ApiLiftingResult } from './results';
import { distinctLifts, type LiftedRow, withinOneEdition } from './performances';
import { ATHLETE_LABEL_SEPARATOR, athleteLabel, normalizeName, numberedLabels, wrappedLabelYear } from './names';
import { countedLifterOf, countedLifters, hasNamesakes, soleLifter } from './lifterKeys';
import { selectAthlete } from './athleteChoice';
import { LIFTERS_OF_NAME_MAX } from './boundedRead';
import { groupOfAge } from './elite';
import { titleCase } from './normalize';
import type { SearchAnswer } from './nameSearch';
import { isPlausibleResult } from './plausible';
import { compareBytes } from './sort';

export type WrappedStats = {
  totalWeightLifted: number;
  totalMeets: number;
  makePercentage: number;
  attemptsTaken: number;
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

const wasTaken = (attempt: number | null | undefined): attempt is number => typeof attempt === 'number' && attempt !== 0;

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

function meetEditions(rows: readonly LiftedRow[]): string[] {
  const firstDays = new Map<string, string[]>();
  return rows.map((row) => {
    const name = normalizeName(row.meet);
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
      if (attempt > 0) {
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
    totalMeets: meetNames.size,
    makePercentage,
    attemptsTaken: taken,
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

export const inDateOrder = <Row extends { date: string }>(rows: readonly Row[]): Row[] => [...rows].sort((a, b) => compareBytes(a.date, b.date));

export function selectWrapped(search: SearchAnswer): WrappedAnswer {
  const choice = selectAthlete(search);
  switch (choice.kind) {
    case 'none':
      return search.truncated ? { kind: 'narrow' } : { kind: 'none', suggestions: search.suggestions };
    case 'ambiguous':
      return choice;
    case 'athlete':
      if (search.truncated) return { kind: 'tooManyResults', name: choice.name };
      if (hasNamesakes(choice.rows)) return { kind: 'ambiguous', names: [choice.name], truncated: false };
      return { kind: 'athlete', name: choice.name, stats: wrappedStats(inDateOrder(choice.rows)) };
  }
}

function wrappedYear(year: number) {
  if (!Number.isInteger(year) || year < FIRST_WRAPPED_YEAR || year > LAST_WRAPPED_YEAR) {
    throw apiError(400, 'year must be a four-digit year');
  }
  return year;
}

export function wrappedRequest(args: { query: string; year: number; picked?: boolean; pickedYear?: number }) {
  requireNonEmpty('query', args.query);
  const year = wrappedYear(args.year);
  const pickedYear = args.pickedYear === undefined ? undefined : wrappedYear(args.pickedYear);
  const selection = args.picked ? args.query.trim() : '';
  const separator = selection.indexOf(ATHLETE_LABEL_SEPARATOR);
  const name = separator > 0 ? selection.slice(0, separator) : args.query;
  return { name, labelYear: wrappedLabelYear(selection, year, pickedYear), selection: separator > 0 ? selection : null };
}

type Profile = { wso?: string; birthYear?: number };

export function wrappedChoices(name: string, year: number, profiles: ReadonlyMap<string | undefined, Profile | null>) {
  const ids = [...profiles.keys()];
  const labels = numberedLabels(ids.map((id) => {
    if (id === undefined) return `${name}${ATHLETE_LABEL_SEPARATOR}Other Results`;
    const profile = profiles.get(id);
    const age = profile?.birthYear === undefined ? null : groupOfAge(year - profile.birthYear);
    return athleteLabel(name, profile?.wso, age === null ? null : titleCase(age));
  }));
  return ids.map((id, index) => ({ id, label: itemAt(labels, index) })).sort((a, b) => compareBytes(a.label, b.label));
}

export function wrappedPeople(history: readonly ApiLiftingResult[]) {
  const holders = countedLifters(history);
  const ids: (string | undefined)[] = [...holders].sort().slice(0, LIFTERS_OF_NAME_MAX);
  if (soleLifter(history) === null && history.some((row) => countedLifterOf(row) === null)) ids.push(undefined);
  return { ids, truncated: holders.size > LIFTERS_OF_NAME_MAX };
}
