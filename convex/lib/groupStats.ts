import { itemAt } from './json';
import { beats, type Candidate, qpointsOf, rankBests, type RankedFields, sinclairOf } from './leaderboard';
import { countedRowKey, type LifterKey } from './lifterKeys';
import { foldedWords } from './meetNameMatch';
import { normalizeName } from './names';
import type { EditionMedals } from './placings';
import { prMarks } from './prs';
import { compareBytes } from './sort';
import { countedLifts, inDateOrder, isCounted, liftStats, numbersLifted, tookAnyAttempt } from './wrapped';

export const TOP_GROUP_LIFTERS = 15;

export type GroupResult = { row: RankedFields; totalPr: boolean };

export type Registration = [name: string, meet: string];

export class GroupMembers {
  private readonly namesByTitle = new Map<string, Map<string, string>>();
  private readonly foldedTitles = new Map<string, string>();

  constructor(registrations: Iterable<Registration>, titlesByMeet: ReadonlyMap<string, readonly string[]>) {
    for (const [name, meet] of registrations) {
      for (const title of new Set([meet, ...(titlesByMeet.get(meet) ?? [])].map((each) => this.folded(each)))) {
        const names = this.namesByTitle.get(title) ?? new Map<string, string>();
        names.set(normalizeName(name), name);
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

  entered({ name, meet }: Pick<RankedFields, 'name' | 'meet'>): boolean {
    return this.namesByTitle.get(this.folded(meet))?.has(normalizeName(name)) ?? false;
  }

  namesAt(titles: readonly string[]): string[] {
    const names = new Map<string, string>();
    for (const title of titles) for (const [key, name] of this.namesByTitle.get(this.folded(title)) ?? []) names.set(key, name);
    return [...names.values()].sort(compareBytes);
  }
}

function byLifter<Item>(items: readonly Item[], rowOf: (item: Item) => RankedFields): Map<LifterKey, Item[]> {
  const lifters = new Map<LifterKey, Item[]>();
  for (const item of items) {
    const key = countedRowKey(rowOf(item));
    const own = lifters.get(key);
    if (own) own.push(item);
    else lifters.set(key, [item]);
  }
  return lifters;
}

const liftOf = (row: RankedFields) => `${row.date} ${numbersLifted(row)}`;

export function withTotalPrs(history: readonly RankedFields[]): GroupResult[] {
  return [...byLifter(history, (row) => row).values()].flatMap((rows) => {
    const prs = new Set(prMarks(rows).set.total.map((index) => liftOf(itemAt(rows, index))));
    return rows.map((row) => ({ row, totalPr: prs.has(liftOf(row)) }));
  });
}

const yearOf = (date: string) => date.slice(0, 4);

export type GroupMeet = { titles: string[]; years: string[] };

export function meetsOf(results: readonly GroupResult[]): GroupMeet[] {
  const meets = new Map<string, { titles: Set<string>; years: Set<string> }>();
  for (const { row } of results) {
    const key = normalizeName(row.meet);
    const meet = meets.get(key) ?? { titles: new Set<string>(), years: new Set<string>() };
    meet.titles.add(row.meet);
    meet.years.add(yearOf(row.date));
    meets.set(key, meet);
  }
  return [...meets.values()].map(({ titles, years }) => ({ titles: [...titles].sort(compareBytes), years: [...years] }));
}

export type Medals = Omit<EditionMedals, 'year'>;

export function medalsByYear(answers: readonly { years: readonly string[]; medals: readonly EditionMedals[] }[]): Map<string, Medals> {
  const byYear = new Map<string, Medals>();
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
  medals: Medals | null;
};

function liftsInDateOrder(results: readonly GroupResult[]): { lifters: number; lifts: RankedFields[] } {
  const lifters = [...byLifter(results, ({ row }) => row)]
    .sort(([a], [b]) => compareBytes(a, b))
    .map(([, own]) => countedLifts(inDateOrder(own.map(({ row }) => row))))
    .filter((lifts) => lifts.length > 0);
  return { lifters: lifters.length, lifts: inDateOrder(lifters.flat()) };
}

export function groupYears(results: readonly GroupResult[], medals: ReadonlyMap<string, Medals> | null): GroupYear[] {
  const prs = new Set(results.filter(({ totalPr }) => totalPr).map(({ row }) => row));
  const byYear = new Map<string, GroupResult[]>();
  for (const result of results) {
    const year = yearOf(result.row.date);
    const own = byYear.get(year);
    if (own) own.push(result);
    else byYear.set(year, [result]);
  }
  return [...byYear]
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
          make_rate: tookAnyAttempt(lifts) ? stats.makePercentage : null,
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
  const own = byLifter(counted, (row) => row);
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
      first: lifts.at(0)?.date ?? row.date,
      latest: lifts.at(-1)?.date ?? row.date,
    };
  });
}
