import { yearOf } from './dates';
import { groupBy } from './groupBy';
import { itemAt } from './json';
import { beats, type Candidate, qpointsOf, rankBests, type RankedFields, sinclairOf } from './leaderboard';
import { countedKey, countedLifterOf, countedRowKey, soleLifter } from './lifterKeys';
import { fitsDivision, type LifterFacts } from './lifters';
import { foldedWords } from './meetNameMatch';
import type { MedalCounts } from './medals';
import { normalizeName } from './names';
import type { EditionMedals } from './placings';
import { prMarks } from './prs';
import { compareBytes } from './sort';
import { performanceIndexes } from './performances';
import { countedLifts, inDateOrder, isCounted, liftStats } from './wrapped';

export const TOP_GROUP_LIFTERS = 15;

export type GroupResult = { row: RankedFields; totalPr: boolean; unlinked: boolean };

export type Registration = [name: string, meet: string, lifter: string | null];

export function entrantsOf(registrations: Iterable<Registration>): { nameKey: string; entrant: string | null }[] {
  const lifters = new Map<string, Set<string | null>>();
  for (const [name, , lifter] of registrations) {
    const key = normalizeName(name);
    lifters.set(key, (lifters.get(key) ?? new Set()).add(lifter));
  }
  return [...lifters].map(([nameKey, own]) => {
    const [only = null, ...others] = own;
    return { nameKey, entrant: others.length === 0 ? only : null };
  });
}

export class GroupMembers {
  private readonly namesByTitle = new Map<string, Map<string, Set<string | null>>>();
  private readonly ambiguous = new Map<string, Set<string>>();
  private readonly foldedTitles = new Map<string, string>();

  constructor(registrations: Iterable<Registration>, meets: ReadonlyMap<string, [string[], string[]]>) {
    for (const [meet, [titles, shared]] of meets) {
      for (const title of [meet, ...titles]) {
        const key = this.folded(title);
        const names = this.ambiguous.get(key) ?? new Set<string>();
        for (const name of shared) names.add(name);
        this.ambiguous.set(key, names);
      }
    }
    for (const [name, meet, lifter] of registrations) {
      const key = normalizeName(name);
      for (const title of new Set([meet, ...(meets.get(meet)?.[0] ?? [])].map((each) => this.folded(each)))) {
        const names = this.namesByTitle.get(title) ?? new Map<string, Set<string | null>>();
        const lifters = names.get(key) ?? new Set<string | null>();
        lifters.add(lifter);
        names.set(key, lifters);
        this.namesByTitle.set(title, names);
      }
    }
  }

  private folded(title: string): string {
    const known = this.foldedTitles.get(title);
    if (known !== undefined) return known;
    const folded = foldedWords(title);
    this.foldedTitles.set(title, folded);
    return folded;
  }

  entered(row: RankedFields, { shared, unlinked, ofUnknownPerson }: { shared: boolean; unlinked: boolean; ofUnknownPerson: boolean }): boolean {
    const title = this.folded(row.meet);
    const name = normalizeName(row.name);
    const entered = this.namesByTitle.get(title)?.get(name);
    if (!entered) return false;
    const id = countedLifterOf(row);
    if (ofUnknownPerson && !entered.has(null)) return false;
    const verified = id !== null && entered.has(id);
    if (verified && !unlinked) return true;
    if (this.ambiguous.get(title)?.has(name)) return false;
    return id === null || verified || (!shared && entered.has(null));
  }
}

const lifterOf = ({ row }: GroupResult) => countedRowKey(row);

export const hasUnlinkedResultsFor = (history: readonly RankedFields[], entrant: string): boolean =>
  soleLifter(history) === entrant && history.some((row) => countedLifterOf(row) === null);

function creditedTo(history: readonly RankedFields[], entrant: LifterFacts | null): RankedFields[] {
  if (!entrant || soleLifter(history) !== entrant.athleteId) return [...history];
  return history.map((row) =>
    countedLifterOf(row) === null && fitsDivision(row, entrant) ? { ...row, sole_lifter_id: entrant.athleteId } : row);
}

export function withTotalPrs(history: readonly RankedFields[], entrant: LifterFacts | null = null): GroupResult[] {
  const unlinked = new Set<RankedFields>();
  const credited = creditedTo(history, entrant);
  credited.forEach((row, index) => {
    if (countedLifterOf(itemAt(history, index)) === null) unlinked.add(row);
  });
  return [...groupBy(credited, countedRowKey).values()].flatMap((rows) => {
    const indexes = performanceIndexes(rows);
    const prs = new Set(prMarks(rows).set.total.map((index) => itemAt(indexes, index)));
    return rows.map((row, index) => ({ row, totalPr: prs.has(itemAt(indexes, index)), unlinked: unlinked.has(row) }));
  });
}

type Participant = { name: string; lifter: string | null };

export function meetsOf(results: readonly GroupResult[]) {
  return [...groupBy(results, ({ row }) => normalizeName(row.meet)).values()].map((edition) => {
    const titles = new Set<string>();
    const years = new Set<string>();
    const members = new Map<string, Participant>();
    for (const { row, unlinked } of edition) {
      titles.add(row.meet);
      years.add(yearOf(row.date));
      const lifter = unlinked ? null : countedLifterOf(row);
      members.set(countedKey(lifter, normalizeName(row.name)), { name: row.name, lifter });
    }
    return { titles: [...titles].sort(compareBytes), years: [...years], members: [...members.values()] };
  });
}

export function medalsByYear(answers: readonly { years: readonly string[]; medals: readonly EditionMedals[] }[]): Map<string, MedalCounts> {
  const byYear = new Map<string, MedalCounts>();
  for (const { years, medals } of answers) {
    for (const { year, gold, silver, bronze } of medals) {
      if (!years.includes(year)) continue;
      const won = byYear.get(year) ?? { gold: 0, silver: 0, bronze: 0 };
      byYear.set(year, { gold: won.gold + gold, silver: won.silver + silver, bronze: won.bronze + bronze });
    }
  }
  return byYear;
}

export type GroupYear = {
  year: string;
  athletes: number;
  meets: number;
  results: number;
  make_rate: number | null;
  weight_lifted: number;
  best_snatch: number;
  best_cj: number;
  best_total: number;
  average_total: number;
  top_meet: string | null;
  total_prs: number;
  medals: MedalCounts | null;
};

function liftsInDateOrder(results: readonly GroupResult[]): { lifters: number; lifts: RankedFields[] } {
  const lifters = [...groupBy(results, lifterOf)]
    .sort(([a], [b]) => compareBytes(a, b))
    .map(([, own]) => countedLifts(inDateOrder(own.map(({ row }) => row))))
    .filter((lifts) => lifts.length > 0);
  return { lifters: lifters.length, lifts: inDateOrder(lifters.flat()) };
}

export function groupYears(results: readonly GroupResult[], medals: ReadonlyMap<string, MedalCounts> | null): GroupYear[] {
  const prs = new Set(results.filter(({ totalPr }) => totalPr).map(({ row }) => row));
  return [...groupBy(results, ({ row }) => yearOf(row.date))]
    .sort(([a], [b]) => compareBytes(a, b))
    .flatMap(([year, rows]) => {
      const { lifters, lifts } = liftsInDateOrder(rows);
      if (lifts.length === 0) return [];
      const stats = liftStats(lifts);
      return [
        {
          year,
          athletes: lifters,
          meets: stats.totalMeets,
          results: lifts.length,
          make_rate: stats.attemptsTaken > 0 ? stats.makePercentage : null,
          weight_lifted: stats.totalWeightLifted,
          best_snatch: stats.bestSnatch,
          best_cj: stats.bestCleanJerk,
          best_total: stats.bestTotal,
          average_total: stats.averageTotal,
          top_meet: stats.topMeet,
          total_prs: lifts.filter((row) => prs.has(row)).length,
          medals: medals === null ? null : (medals.get(year) ?? { gold: 0, silver: 0, bronze: 0 }),
        },
      ];
    });
}

export type GroupLifter = {
  name: string;
  best_total: number;
  age: string;
  date: string;
  best_sinclair: number | null;
  best_qpoints: number | null;
  results: number;
  first: string;
  latest: string;
};

const highest = (scores: readonly (number | null)[]): number | null =>
  scores.reduce<number | null>((best, score) => (score !== null && (best === null || score > best) ? score : best), null);

function bestTotal(counted: readonly RankedFields[]): Candidate | null {
  return counted
    .filter((row) => row.total > 0)
    .map((row): Candidate => ({ row, value: row.total }))
    .reduce<Candidate | null>((best, next) => (best === null || beats(next, best) ? next : best), null);
}

export function topLifters(results: readonly GroupResult[]): GroupLifter[] {
  const counted = results.map(({ row }) => row).filter(isCounted);
  const own = groupBy(counted, countedRowKey);
  const bests = [...own.values()].map(bestTotal).filter((best) => best !== null);
  return rankBests(bests, TOP_GROUP_LIFTERS).map(({ row }) => {
    const rows = own.get(countedRowKey(row)) ?? [];
    const lifts = countedLifts(inDateOrder(rows));
    return {
      name: row.name,
      best_total: row.total,
      age: row.age,
      date: row.date,
      best_sinclair: highest(rows.map(sinclairOf)),
      best_qpoints: highest(rows.map(qpointsOf)),
      results: lifts.length,
      first: lifts[0]?.date ?? row.date,
      latest: lifts[lifts.length - 1]?.date ?? row.date,
    };
  });
}
