import { isRecord } from './json';
import { ADAPTIVE_SEASON_RESULTS_MAX, DIVISION_YEAR_RESULTS_MAX, INTL_RANKINGS_MAX, QUALIFYING_TOTALS_MAX, RECORDS_MAX, STANDARDS_MAX, WSO_RECORDS_MAX, readAll } from './boundedRead';
import type { Infer } from 'convex/values';
import type { QueryCtx } from '../_generated/server';
import type { recordHolder } from '../schema';
import { genderWordPattern } from './gender';
import { countedRowKey, type CountedRow } from './lifterKeys';
import { apiRowOf } from './lifterEntries';
import { normalizeGender } from './normalize';
import { federationOfRow, isShownByDefault, type FederationFilter } from './federations';
import { isPlausibleResult } from './plausible';
import { listedResults, unresolvedResult } from './results';
import { narrowedByAgeAndGender } from './referenceFilters';
import { compareBytes, compareCollated, sortByWeightClass } from './sort';
import { apiError } from './validation';
import { classNamedIn, IWF_SENIOR_CLASSES_2025, IWF_SENIOR_CLASSES_2026 } from './weightClass';
import { visibleRecordRegion } from './wsoSources';

export type ApiRecordHolder = { name: string; date: string | null; location: string | null };

function apiHolder(holder: Infer<typeof recordHolder> | undefined): ApiRecordHolder | null {
  if (!holder) return null;
  return { name: holder.name, date: holder.date ?? null, location: holder.location ?? null };
}

const UNSET_RECORD = 0;

function apiHolders(row: { snatchBy?: Infer<typeof recordHolder>; cjBy?: Infer<typeof recordHolder>; totalBy?: Infer<typeof recordHolder> }) {
  return { snatch_by: apiHolder(row.snatchBy), cj_by: apiHolder(row.cjBy), total_by: apiHolder(row.totalBy) };
}

export async function computeRecords(ctx: QueryCtx, shown: FederationFilter = isShownByDefault) {
  const rows = (await readAll(ctx.db.query('records'), RECORDS_MAX, 'records')).filter((r) => shown(r.recordType));
  return sortByWeightClass(rows, (r) => r.weightClass).map((r) => ({
    age_category: r.ageCategory,
    cj_record: r.cjRecord ?? UNSET_RECORD,
    snatch_record: r.snatchRecord ?? UNSET_RECORD,
    total_record: r.totalRecord ?? UNSET_RECORD,
    weight_class: r.weightClass,
    gender: normalizeGender(r.gender),
    record_type: r.recordType,
    ...apiHolders(r),
  }));
}

export async function computeStandards(ctx: QueryCtx, shown: FederationFilter = isShownByDefault) {
  const rows = (await readAll(ctx.db.query('standards'), STANDARDS_MAX, 'standards')).filter((r) => shown(r.federation));
  return sortByWeightClass(rows, (r) => r.weightClass).map((r) => ({
    federation: federationOfRow(r.federation),
    age_category: r.ageCategory,
    gender: normalizeGender(r.gender),
    standard_a: r.standardA,
    standard_b: r.standardB ?? null,
    weight_class: r.weightClass,
  }));
}

export async function computeQualifyingTotals(ctx: QueryCtx, shown: FederationFilter = isShownByDefault) {
  const rows = (await readAll(ctx.db.query('qualifying_totals'), QUALIFYING_TOTALS_MAX, 'qualifying totals')).filter((r) => shown(r.federation));
  return sortByWeightClass(rows, (r) => r.weightClass).map((r) => ({
    federation: federationOfRow(r.federation),
    event_name: r.eventName,
    gender: normalizeGender(r.gender),
    age_category: r.ageCategory,
    weight_class: r.weightClass,
    qualifying_total: r.qualifyingTotal,
    invitation_total: r.invitationTotal ?? null,
  }));
}

export async function computeIntlRankings(ctx: QueryCtx) {
  const complete = [];
  for (const r of await readAll(ctx.db.query('intl_rankings'), INTL_RANKINGS_MAX, 'international rankings')) {
    if (
      r.meet === undefined ||
      r.ranking === undefined ||
      r.name === undefined ||
      r.weightClass === undefined ||
      r.total === undefined ||
      r.percentA === undefined ||
      r.gender === undefined ||
      r.ageCategory === undefined
    ) {
      continue;
    }
    complete.push({
      meet: r.meet,
      ranking: r.ranking,
      name: r.name,
      weight_class: r.weightClass,
      total: r.total,
      percent_a: r.percentA,
      gender: normalizeGender(r.gender),
      age_category: r.ageCategory,
    });
  }
  return complete.sort((a, b) => b.ranking - a.ranking);
}

export type RankedTotal = { name: string; total: number };

export type LinkedTotal = RankedTotal & CountedRow;

export type Ranked<T> = T & { rank: number };

export function rankedByTotal<T extends { total: number }>(rows: readonly T[]): Ranked<T>[] {
  let rank = 0;
  let above: number | undefined;
  return rows.map((row, index) => {
    if (row.total !== above) rank = index + 1;
    above = row.total;
    return { ...row, rank };
  });
}

export const nationalRankingOf = (rows: Iterable<LinkedTotal>): Ranked<RankedTotal>[] => rankedByTotal(bestTotalPerAthlete(rows).map(({ name, total }) => ({ name, total })));

const linkedRow = (row: { name: string; total: number; lifterId?: string; soleLifterId?: string }): LinkedTotal => ({ ...apiRowOf(row), total: row.total });

const NATIONAL_RANKING_PAGE_SIZE = 1000;

export async function nationalRankingPage(ctx: QueryCtx, federation: string, ageCategory: string, cursor: string | null) {
  const page = await ctx.db.query('lifting_results')
    .withIndex('by_federation_age_and_date', (q) => q.eq('federation', federation).eq('age', ageCategory))
    .paginate({ cursor, numItems: NATIONAL_RANKING_PAGE_SIZE });
  const rows = page.page.flatMap((row) => (rankable(row) ? [linkedRow(row)] : []));
  return { rows: bestTotalPerAthlete(rows), cursor: page.continueCursor, isDone: page.isDone };
}

function rankable<T extends Parameters<typeof isPlausibleResult>[0] & Parameters<typeof unresolvedResult>[0]>(row: T): row is T & { total: number } {
  return !unresolvedResult(row) && typeof row.total === 'number' && row.total > 0 && isPlausibleResult(row);
}

export function keepBestTotal<T extends LinkedTotal>(best: Map<string, T>, row: T) {
  const key = countedRowKey(row);
  const existing = best.get(key);
  if (!existing || existing.total < row.total || (existing.total === row.total && compareBytes(row.name, existing.name) < 0)) best.set(key, row);
}

export function bestTotalPerAthlete<T extends LinkedTotal>(rows: Iterable<T>): T[] {
  const best = new Map<string, T>();
  for (const row of rows) keepBestTotal(best, row);
  return Array.from(best.values()).sort((a, b) => b.total - a.total || compareBytes(a.name, b.name));
}

export type DatedTotal = RankedTotal & { date: string };

type LinkedDatedTotal = LinkedTotal & { date: string };

export async function computeNationalRankingsForYear(
  ctx: QueryCtx,
  federation: string,
  ageCategory: string,
  year: string,
): Promise<Ranked<DatedTotal>[]> {
  const rows = await readAll(
    ctx.db
      .query('lifting_results')
      .withIndex('by_federation_age_and_date', (q) =>
        q.eq('federation', federation).eq('age', ageCategory).gte('date', `${year}-01-01`).lte('date', `${year}-12-31`),
      ),
    DIVISION_YEAR_RESULTS_MAX,
    'results of one division in one year',
  );
  const ranked: LinkedDatedTotal[] = [];
  for (const row of rows) {
    if (rankable(row)) ranked.push({ ...linkedRow(row), date: row.date });
  }
  return rankedByTotal(bestTotalPerAthlete(ranked).map(({ name, total, date }) => ({ name, total, date })));
}

type RankingGender = 'Men' | 'Women';

type ClassSet = Record<RankingGender, readonly string[]>;
type ClassEra = { senior: ClassSet; '16-17': ClassSet; '14-15': ClassSet; under13: ClassSet };

export const CLASS_ERAS: readonly ClassEra[] = [
  {
    senior: IWF_SENIOR_CLASSES_2026,
    '16-17': {
      Men: ['55', '60', '65', '70', '75', '85', '95', '95+'],
      Women: ['45', '49', '53', '57', '61', '69', '77', '77+'],
    },
    '14-15': {
      Men: ['50', '55', '60', '65', '70', '75', '85', '95', '95+'],
      Women: ['45', '49', '53', '57', '61', '69', '77', '77+'],
    },
    under13: {
      Men: ['32', '36', '40', '45', '50', '55', '60', '65', '70', '70+'],
      Women: ['30', '33', '37', '41', '45', '49', '53', '57', '61', '61+'],
    },
  },
  {
    senior: IWF_SENIOR_CLASSES_2025,
    '16-17': {
      Men: ['56', '60', '65', '71', '79', '88', '94', '94+'],
      Women: ['44', '48', '53', '58', '63', '69', '77', '77+'],
    },
    '14-15': {
      Men: ['48', '52', '56', '60', '65', '71', '79', '79+'],
      Women: ['40', '44', '48', '53', '58', '63', '69', '69+'],
    },
    under13: {
      Men: ['32', '36', '40', '44', '48', '52', '56', '60', '65', '65+'],
      Women: ['30', '33', '36', '40', '44', '48', '53', '58', '63', '63+'],
    },
  },
];
const MASTERS_BANDS = ['35-39', '40-44', '45-49', '50-54', '55-59', '60-64', '65-69', '70-74', '75-79', '80-84', '85-89', '90+'];

export const RANKING_DIVISIONS: ReadonlySet<string> = (() => {
  const divisions = new Set<string>();
  for (const era of CLASS_ERAS) {
    for (const gender of ['Men', 'Women'] as const) {
      for (const weight of era.senior[gender]) {
        divisions.add(`Open ${gender}'s ${weight}kg`);
        divisions.add(`Junior ${gender}'s ${weight}kg`);
        for (const band of MASTERS_BANDS) divisions.add(`${gender}'s Masters (${band}) ${weight}kg`);
      }
      for (const weight of era['16-17'][gender]) divisions.add(`${gender}'s 16-17 Age Group ${weight}kg`);
      for (const weight of era['14-15'][gender]) divisions.add(`${gender}'s 14-15 Age Group ${weight}kg`);
      for (const weight of era.under13[gender]) {
        divisions.add(`${gender}'s 13 Under Age Group ${weight}kg`);
        divisions.add(`${gender}'s 11 Under Age Group ${weight}kg`);
      }
    }
  }
  return divisions;
})();

export function currentWeightClasses(gender: RankingGender): ReadonlySet<string> {
  return new Set(CLASS_ERAS.flatMap((era) => [...era.senior[gender], ...era['16-17'][gender], ...era['14-15'][gender], ...era.under13[gender]]));
}

export function isRankingDivision(ageCategory: string): boolean {
  return RANKING_DIVISIONS.has(ageCategory);
}

const RANKING_FEDERATIONS: ReadonlySet<string> = new Set(['USAW', 'USAMW']);

export async function requireKnownRankingClass(ctx: QueryCtx, federation: string, ageCategory: string): Promise<void> {
  if (!RANKING_FEDERATIONS.has(federation)) {
    const anyInFederation = await listedResults(ctx.db.query('lifting_results').withIndex('by_federation_age_and_date', (q) => q.eq('federation', federation))).first();
    if (anyInFederation === null) throw apiError(404, `unknown federation '${federation}'`);
  }
  if (isRankingDivision(ageCategory)) return;
  const anyInClass = await listedResults(
    ctx.db.query('lifting_results').withIndex('by_federation_age_and_date', (q) => q.eq('federation', federation).eq('age', ageCategory)),
  ).first();
  if (anyInClass === null) throw apiError(404, `unknown age category '${ageCategory}' for ${federation}`);
}

export function distinctCollated(values: Iterable<string>): string[] {
  return Array.from(new Set(values)).sort(compareCollated);
}

const CLUBS_PER_PAGE = 100;

export async function clubNamesPage(ctx: QueryCtx, after: string | null): Promise<{ clubs: string[]; after: string | null }> {
  const clubs: string[] = [];
  let last = after ?? '';
  for (let i = 0; i < CLUBS_PER_PAGE; i += 1) {
    const lower = last;
    const row = await ctx.db.query('athletes').withIndex('by_club', (q) => q.gt('club', lower)).first();
    if (!row) return { clubs, after: null };
    clubs.push(row.club);
    last = row.club;
  }
  return { clubs, after: last };
}

export async function computeWsoList(ctx: QueryCtx, include: FederationFilter = isShownByDefault): Promise<string[]> {
  const rows = await readAll(ctx.db.query('wso_records'), WSO_RECORDS_MAX, 'WSO records');
  return distinctCollated([...new Set(rows.map((r) => r.wso))].filter((name) => visibleRecordRegion(name, include) === name));
}

export type WsoRecordRow = {
  age_category: string;
  cj_record: number | null;
  gender: string;
  snatch_record: number | null;
  total_record: number | null;
  weight_class: string;
  wso: string;
  snatch_by: ApiRecordHolder | null;
  cj_by: ApiRecordHolder | null;
  total_by: ApiRecordHolder | null;
};

export const isWsoRecordRow = (item: unknown): item is WsoRecordRow =>
  isRecord(item) && typeof item.wso === 'string' && typeof item.age_category === 'string' && typeof item.gender === 'string' && typeof item.weight_class === 'string';

export async function computeWsoRows(ctx: QueryCtx, name: string, include: FederationFilter = isShownByDefault): Promise<WsoRecordRow[]> {
  const wso = visibleRecordRegion(name, include);
  if (!wso) return [];
  const rows = (
    await readAll(
      ctx.db
        .query('wso_records')
        .withIndex('by_wso', (q) => q.eq('wso', wso)),
      WSO_RECORDS_MAX,
      'WSO records',
    )
  ).sort(
    (a, b) =>
      compareCollated(normalizeGender(a.gender), normalizeGender(b.gender)) ||
      compareCollated(a.ageCategory, b.ageCategory) ||
      compareCollated(a.weightClass, b.weightClass) ||
      a._creationTime - b._creationTime,
  );
  return sortByWeightClass(rows, (r) => r.weightClass).map((r) => ({
    age_category: r.ageCategory,
    cj_record: r.cjRecord ?? null,
    gender: normalizeGender(r.gender),
    snatch_record: r.snatchRecord ?? null,
    total_record: r.totalRecord ?? null,
    weight_class: r.weightClass,
    wso: r.wso,
    ...apiHolders(r),
  }));
}

export function filterWsoRows(rows: WsoRecordRow[], ageCategory?: string, gender?: string): WsoRecordRow[] {
  return narrowedByAgeAndGender(rows, { ageCategory, gender });
}

export function wsoAgeGroups(rows: WsoRecordRow[]): string[] {
  return distinctCollated(rows.map((r) => r.age_category));
}

export const ADAPTIVE_RECORDS_SEASON_START = '2026';

const MEN = genderWordPattern('Men', 'label');
const WOMEN = genderWordPattern('Women', 'label');

export type AdaptiveGender = 'men' | 'women';

export function requireAdaptiveGender(gender: string): AdaptiveGender {
  const folded = gender.toLowerCase();
  if (folded === 'men' || folded === 'women') return folded;
  throw apiError(400, "gender must be 'men' or 'women'");
}

function matchesGender(age: string, gender: AdaptiveGender): boolean {
  if (gender === 'men') return MEN.test(age) && !WOMEN.test(age);
  return WOMEN.test(age);
}

export type AdaptiveRecord = { weight_class: string; snatch: number; cj: number; total: number };

export async function computeAdaptiveRecords(
  ctx: QueryCtx,
  gender: AdaptiveGender,
  season: string,
): Promise<AdaptiveRecord[]> {
  const rows = await readAll(
    ctx.db
      .query('lifting_results')
      .withIndex('by_adaptive_and_date', (q) => q.eq('adaptive', true).gte('date', `${season}-01-01`)),
    ADAPTIVE_SEASON_RESULTS_MAX,
    'adaptive results in one season',
  );

  const byClass = new Map<string, AdaptiveRecord>();
  for (const row of rows) {
    if (!isShownByDefault(row.federation) || unresolvedResult(row)) continue;
    const age = row.age ?? '';
    if (!matchesGender(age, gender)) continue;
    const weightClass = classNamedIn(age, 'firstOutsideParentheses');
    if (weightClass === null) continue;
    const current = byClass.get(weightClass) ?? { weight_class: weightClass, snatch: 0, cj: 0, total: 0 };
    byClass.set(weightClass, {
      weight_class: weightClass,
      snatch: Math.max(current.snatch, row.snatchBest ?? 0),
      cj: Math.max(current.cj, row.cjBest ?? 0),
      total: Math.max(current.total, row.total ?? 0),
    });
  }
  const ordered = Array.from(byClass.values()).sort((a, b) => compareBytes(a.weight_class, b.weight_class));
  return sortByWeightClass(ordered, (r) => r.weight_class);
}
