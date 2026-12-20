import { isAnything, isString, isListOf, isPairOf, isStringList, isStringOrNull, parsedAs } from './lib/json';
import { MEET_ROSTER_MAX, readAll } from './lib/boundedRead';
import { v } from 'convex/values';
import { premiumQuery } from './lib/access';
import type { QueryCtx } from './_generated/server';
import { revalidated, revalidatedText, type Revalidated } from './lib/etag';
import type { Doc } from './_generated/dataModel';
import { clubKey, clubLabels } from './lib/clubs';
import {
  clubAthleteCount,
  clubStats,
  computeStatsRows,
  computeStatsRowsOfWso,
  isPlaceholderMeet,
  meetByName,
  meetResultTitles,
  readStatsViewItems,
  SHOWN_RESULT_RANGES,
  shownResultOfMeetWithRanges,
  wsoStats,
} from './lib/meetData';
import { paddedDate, type MeetStatus } from './lib/meetStatus';
import { ADAPTIVE_RECORDS_SEASON_START, clubNamesPage, computeAdaptiveRecords, computeIntlRankings, computeNationalRankingsForYear, computeQualifyingTotals, computeRecords, computeStandards, computeWsoList, computeWsoRows, distinctCollated, filterWsoRows, bestTotalPerAthlete, nationalRankingPage, rankedTotalOf, requireAdaptiveGender, requireKnownRankingClass, wsoAgeGroups as ageGroupsOf, type WsoRecordRow, isWsoRecordRow } from './lib/referenceData';
import { athleteGenderLabel } from './lib/normalize';
import { DOCUMENTS_ONE_QUERY_MAY_READ, INDEX_RANGES_ONE_QUERY_MAY_READ } from './lib/readBudget';
import { compareCollated } from './lib/sort';
import {
  narrowedByAgeAndGender,
  qualifyingTotalCategories as categoriesOfQualifyingTotals,
  recordCategories as categoriesOfRecords,
  requireFilterValues,
  isFilterableRow,
  sameFilterValue,
  type FilterableRow,
  type ReferenceFilter,
} from './lib/referenceFilters';
import {
  adaptiveKey,
  ADAPTIVE_VIEW_ARGS,
  meetKey,
  natKey,
  qualifyingTotalsOfEventKey,
  recordsOfFederationKey,
  REF_VIEWS,
  wsoKey,
} from './lib/viewKeys';
import { readFreshView, readViewAnyAge, readViewJsonAnyAge } from './lib/views';
import { apiError, requireNonEmpty } from './lib/validation';
import { visibleRecordRegion } from './lib/wsoSources';
import { everyFederation, federationFilter, federationOfRow, includeFederationsArg, includesAnyHidden, type FederationFilter } from './lib/federations';

const ifNoneMatch = v.optional(v.string());

async function viewOrLive(
  ctx: QueryCtx,
  key: string,
  ifNoneMatch: string | undefined,
  compute: () => Promise<unknown>,
): Promise<Revalidated> {
  const view = await readFreshView(ctx, key);
  if (view) return await revalidatedText(view.etag, view.json, ifNoneMatch);
  return revalidated(await compute(), ifNoneMatch);
}

const filterValue = v.optional(v.string());

async function narrowedViewOrLive(
  ctx: QueryCtx,
  key: string,
  filter: ReferenceFilter,
  ifNoneMatch: string | undefined,
  compute: () => Promise<FilterableRow[]>,
): Promise<Revalidated> {
  const view = await readFreshView(ctx, key);
  const narrows = filter.ageCategory !== undefined || filter.gender !== undefined;
  if (view && !narrows) return await revalidatedText(view.etag, view.json, ifNoneMatch);
  const rows = view ? await view.items(isFilterableRow) : await compute();
  return revalidated(narrowedByAgeAndGender(rows, filter), ifNoneMatch);
}

function referenceFederations(federation: string | undefined, includeFederations: readonly string[] | undefined): FederationFilter | null {
  if (federation !== undefined) return (rowFederation) => sameFilterValue(federationOfRow(rowFederation), federation);
  if (!includesAnyHidden(includeFederations)) return null;
  return federationFilter(includeFederations);
}

export const records = premiumQuery('reference:records', {
  args: { ifNoneMatch, federation: filterValue, ageCategory: filterValue, gender: filterValue, includeFederations: includeFederationsArg },
  handler: async (ctx, { ifNoneMatch, federation, ageCategory, gender, includeFederations }) => {
    requireFilterValues({ federation, ageCategory, gender });
    const included = federation === undefined ? referenceFederations(undefined, includeFederations) : null;
    if (included !== null) return revalidated(narrowedByAgeAndGender(await computeRecords(ctx, included), { ageCategory, gender }), ifNoneMatch);
    if (federation === undefined && ageCategory === undefined && gender === undefined) {
      return await viewOrLive(ctx, REF_VIEWS.records, ifNoneMatch, () => computeRecords(ctx));
    }
    const key = federation === undefined ? REF_VIEWS.records : recordsOfFederationKey(federation);
    return await narrowedViewOrLive(ctx, key, { ageCategory, gender }, ifNoneMatch, async () =>
      federation === undefined ? await computeRecords(ctx) : (await computeRecords(ctx, everyFederation)).filter((row) => sameFilterValue(row.record_type, federation)),
    );
  },
});

export const recordCategories = premiumQuery('reference:recordCategories', {
  args: { ifNoneMatch, includeFederations: includeFederationsArg },
  handler: async (ctx, args) => {
    const included = referenceFederations(undefined, args.includeFederations);
    if (included !== null) return revalidated(categoriesOfRecords(await computeRecords(ctx, included)), args.ifNoneMatch);
    return await viewOrLive(ctx, REF_VIEWS.record_categories, args.ifNoneMatch, async () => categoriesOfRecords(await computeRecords(ctx)));
  },
});

export const standards = premiumQuery('reference:standards', {
  args: { ifNoneMatch, federation: filterValue, includeFederations: includeFederationsArg },
  handler: async (ctx, args) => {
    requireFilterValues({ federation: args.federation });
    const included = referenceFederations(args.federation, args.includeFederations);
    if (included !== null) return revalidated(await computeStandards(ctx, included), args.ifNoneMatch);
    return await viewOrLive(ctx, REF_VIEWS.standards, args.ifNoneMatch, () => computeStandards(ctx));
  },
});

export const qualifyingTotals = premiumQuery('reference:qualifyingTotals', {
  args: { ifNoneMatch, event: filterValue, ageCategory: filterValue, gender: filterValue, federation: filterValue, includeFederations: includeFederationsArg },
  handler: async (ctx, { ifNoneMatch, event, ageCategory, gender, federation, includeFederations }) => {
    requireFilterValues({ event, ageCategory, gender, federation });
    const included = event === undefined || federation !== undefined ? referenceFederations(federation, includeFederations) : null;
    if (included !== null) {
      const totals = (await computeQualifyingTotals(ctx, included)).filter((row) => event === undefined || sameFilterValue(row.event_name, event));
      return revalidated(narrowedByAgeAndGender(totals, { ageCategory, gender }), ifNoneMatch);
    }
    if (event === undefined && ageCategory === undefined && gender === undefined) {
      return await viewOrLive(ctx, REF_VIEWS.qualifying_totals, ifNoneMatch, () => computeQualifyingTotals(ctx));
    }
    const key = event === undefined ? REF_VIEWS.qualifying_totals : qualifyingTotalsOfEventKey(event);
    return await narrowedViewOrLive(ctx, key, { ageCategory, gender }, ifNoneMatch, async () =>
      event === undefined ? await computeQualifyingTotals(ctx) : (await computeQualifyingTotals(ctx, everyFederation)).filter((row) => sameFilterValue(row.event_name, event)),
    );
  },
});

export const qualifyingTotalCategories = premiumQuery('reference:qualifyingTotalCategories', {
  args: { ifNoneMatch, federation: filterValue, includeFederations: includeFederationsArg },
  handler: async (ctx, args) => {
    requireFilterValues({ federation: args.federation });
    const included = referenceFederations(args.federation, args.includeFederations);
    if (included !== null) return revalidated(categoriesOfQualifyingTotals(await computeQualifyingTotals(ctx, included)), args.ifNoneMatch);
    return await viewOrLive(ctx, REF_VIEWS.qualifying_total_categories, args.ifNoneMatch, async () =>
      categoriesOfQualifyingTotals(await computeQualifyingTotals(ctx)),
    );
  },
});

export const intlRankings = premiumQuery('reference:intlRankings', {
  args: { ifNoneMatch },
  handler: async (ctx, args) =>
    await viewOrLive(ctx, REF_VIEWS.intl_rankings, args.ifNoneMatch, () => computeIntlRankings(ctx)),
});

async function viewAnyAgeOrBounded(
  ctx: QueryCtx,
  key: string,
  ifNoneMatch: string | undefined,
  compute: () => Promise<unknown | null>,
): Promise<Revalidated> {
  const view = await readViewAnyAge(ctx, key);
  if (view) return await revalidatedText(view.etag, view.json, ifNoneMatch);
  const answer = await compute();
  if (answer === null) throw apiError(503, 'this list is being built; try again in a minute');
  return revalidated(answer, ifNoneMatch);
}

export const nationalRankings = premiumQuery('reference:nationalRankings', {
  args: { federation: v.string(), ageCategory: v.string(), ifNoneMatch },
  handler: async (ctx, args) => {
    await requireKnownRankingClass(ctx, args.federation, args.ageCategory);
    return await viewAnyAgeOrBounded(ctx, natKey(args.federation, args.ageCategory), args.ifNoneMatch, async () => {
      const page = await nationalRankingPage(ctx, args.federation, args.ageCategory, null);
      if (!page.isDone) return null;
      return bestTotalPerAthlete(page.rows).map(rankedTotalOf);
    });
  },
});

export const nationalRankingsByYear = premiumQuery('reference:nationalRankingsByYear', {
  args: { federation: v.string(), ageCategory: v.string(), year: v.string(), ifNoneMatch },
  handler: async (ctx, args) => {
    if (!/^\d{4}$/.test(args.year)) throw apiError(400, 'year must be a four-digit year');
    await requireKnownRankingClass(ctx, args.federation, args.ageCategory);
    const rankings = await computeNationalRankingsForYear(ctx, args.federation, args.ageCategory, args.year);
    return revalidated(rankings, args.ifNoneMatch);
  },
});

export const wsoList = premiumQuery('reference:wsoList', {
  args: { ifNoneMatch, includeFederations: includeFederationsArg },
  handler: async (ctx, args) => {
    const include = federationFilter(args.includeFederations);
    const view = await readFreshView(ctx, REF_VIEWS.wso_list);
    const wsos = view ? (await view.items(isString)).filter((name) => visibleRecordRegion(name, include) === name) : await computeWsoList(ctx, include);
    return revalidated(wsos, args.ifNoneMatch);
  },
});

export const MAX_REGISTRATION_WSOS = 200;

export const registrationWsos = premiumQuery('reference:registrationWsos', {
  args: {},
  handler: async (ctx) => {
    const names: string[] = [];
    let last = '';
    for (let i = 0; i < MAX_REGISTRATION_WSOS; i += 1) {
      const lower = last;
      const row = await ctx.db.query('athletes').withIndex('by_wso', (q) => q.gt('wso', lower)).first();
      if (!row || typeof row.wso !== 'string') break;
      names.push(row.wso);
      last = row.wso;
    }
    return distinctCollated(names.filter((name) => name.trim() !== ''));
  },
});

async function wsoRows(ctx: QueryCtx, args: { wso: string; includeFederations?: string[] }): Promise<WsoRecordRow[]> {
  const include = federationFilter(args.includeFederations);
  const wso = visibleRecordRegion(args.wso, include);
  if (!wso) return [];
  const view = await readFreshView(ctx, wsoKey(wso));
  return view ? await view.items(isWsoRecordRow) : await computeWsoRows(ctx, wso, include);
}

export const wsoAgeGroups = premiumQuery('reference:wsoAgeGroups', {
  args: { wso: v.string(), ifNoneMatch, includeFederations: includeFederationsArg },
  handler: async (ctx, args) => {
    requireNonEmpty('wso', args.wso);
    return revalidated(ageGroupsOf(await wsoRows(ctx, args)), args.ifNoneMatch);
  },
});

export const wsoRecords = premiumQuery('reference:wsoRecords', {
  args: {
    wso: v.string(),
    includeFederations: includeFederationsArg,
    ageCategory: v.optional(v.string()),
    gender: v.optional(v.string()),
    ifNoneMatch,
  },
  handler: async (ctx, args) => {
    requireNonEmpty('wso', args.wso);
    const rows = await wsoRows(ctx, args);
    return revalidated(filterWsoRows(rows, args.ageCategory, args.gender), args.ifNoneMatch);
  },
});

export const adaptiveRecords = premiumQuery('reference:adaptiveRecords', {
  args: {
    gender: v.string(),
    excludeFederation: v.string(),
    season: v.optional(v.string()),
    ifNoneMatch,
  },
  handler: async (ctx, args) => {
    const season = args.season ?? ADAPTIVE_RECORDS_SEASON_START;
    if (!/^\d{4}$/.test(season)) throw apiError(400, 'season must be a four-digit year');
    const gender = requireAdaptiveGender(args.gender);
    const compute = () => computeAdaptiveRecords(ctx, gender, args.excludeFederation, season);
    const viewed =
      season === ADAPTIVE_RECORDS_SEASON_START &&
      ADAPTIVE_VIEW_ARGS.some((a) => a.gender === gender && a.excludeFederation === args.excludeFederation);
    if (!viewed) return revalidated(await compute(), args.ifNoneMatch);
    return await viewOrLive(ctx, adaptiveKey(gender, args.excludeFederation, season), args.ifNoneMatch, compute);
  },
});

export const clubs = premiumQuery('reference:clubs', {
  args: { ifNoneMatch },
  handler: async (ctx, args) =>
    await viewAnyAgeOrBounded(ctx, REF_VIEWS.clubs, args.ifNoneMatch, async () => {
      const page = await clubNamesPage(ctx, null);
      return page.after === null ? clubLabels(page.clubs) : null;
    }),
});

export async function clubSpellings(ctx: QueryCtx, club: string): Promise<string[]> {
  const text = await readViewJsonAnyAge(ctx, REF_VIEWS.club_spellings);
  const key = clubKey(club);
  const group = text === null ? undefined : parsedAs(text, isListOf(isPairOf(isString, isStringList)), 'the club spellings view').find(([k]) => k === key)?.[1];
  return [club, ...(group ?? []).filter((spelling) => spelling !== club)];
}

const ATHLETE_PAGE_SIZE = 2000;
const UNPAGED_CLUB_ATHLETE_LIMIT = 8192;
const UNPAGED_WSO_ATHLETE_LIMIT = 30000;
const UNPAGED_CLUB_MEET_LIMIT = 4000;
const DOCUMENTS_LEFT_FOR_CLUB_MEET_SEEKS_AND_DATES = 8000;
const UNPAGED_CLUB_DOC_BUDGET = DOCUMENTS_ONE_QUERY_MAY_READ - DOCUMENTS_LEFT_FOR_CLUB_MEET_SEEKS_AND_DATES;

const athleteCursor = v.optional(v.union(v.string(), v.null()));

function clubAthleteRow(r: Doc<'athletes'>) {
  return {
    name: r.name,
    meet: r.meet,
    club: r.club,
    gender: athleteGenderLabel(r.gender),
    weight_class: r.weightClass,
    entry_total: r.entryTotal,
    member_id: r.memberId,
  };
}

async function meetDatesOf(ctx: QueryCtx, rows: readonly Doc<'athletes'>[], lookups: number): Promise<Map<string, string | null>> {
  const meets = [...new Set([...rows].sort((a, b) => b._creationTime - a._creationTime).map((r) => r.meet))].slice(0, Math.max(0, lookups));
  const dates = await Promise.all(meets.map(async (meet) => (await meetByName(ctx, meet))?.startDate ?? null));
  return new Map(meets.map((meet, i) => [meet, dates[i] ?? null]));
}

async function clubAthleteRows(ctx: QueryCtx, rows: Doc<'athletes'>[], dateLookups: number) {
  const meetDates = await meetDatesOf(ctx, rows, dateLookups);
  return rows.sort(namesDescending).map((r) => ({ ...clubAthleteRow(r), meet_date: meetDates.get(r.meet) ?? null }));
}

const namesDescending = (a: Doc<'athletes'>, b: Doc<'athletes'>) => compareCollated(b.name, a.name);

type ReadBudget = { ranges: number; docs: number };

async function unpagedClubAthletes(ctx: QueryCtx, spellings: readonly string[], budget: ReadBudget): Promise<Doc<'athletes'>[]> {
  const read: Doc<'athletes'>[] = [];
  for (const club of spellings) {
    if (budget.ranges <= 0 || budget.docs <= 0) break;
    read.push(...(await unpagedSpellingAthletes(ctx, club, budget)));
  }
  const recentFirst = read.sort((a, b) => b._creationTime - a._creationTime);
  const kept = new Map<string, Doc<'athletes'>>();
  const meets = new Set<string>();
  for (const row of recentFirst) {
    if (kept.size >= UNPAGED_CLUB_ATHLETE_LIMIT) break;
    if (meets.has(row.meet)) continue;
    meets.add(row.meet);
    kept.set(row._id, row);
  }
  for (const row of recentFirst) {
    if (kept.size >= UNPAGED_CLUB_ATHLETE_LIMIT) break;
    kept.set(row._id, row);
  }
  return [...kept.values()];
}

async function unpagedSpellingAthletes(ctx: QueryCtx, club: string, budget: ReadBudget): Promise<Doc<'athletes'>[]> {
  budget.ranges -= 1;
  const recent = await ctx.db
    .query('athletes')
    .withIndex('by_club', (q) => q.eq('club', club))
    .order('desc')
    .take(Math.min(UNPAGED_CLUB_ATHLETE_LIMIT + 1, budget.docs));
  budget.docs -= recent.length;
  if (recent.length <= UNPAGED_CLUB_ATHLETE_LIMIT) return recent;
  const perMeet: Doc<'athletes'>[] = [];
  let last: string | null = null;
  for (let i = 0; i < UNPAGED_CLUB_MEET_LIMIT && budget.ranges > 0; i += 1) {
    const after: string | null = last;
    budget.ranges -= 1;
    const row: Doc<'athletes'> | null = await ctx.db
      .query('athletes')
      .withIndex('by_club_and_meet', (q) => (after === null ? q.eq('club', club) : q.eq('club', club).gt('meet', after)))
      .first();
    if (!row) break;
    perMeet.push(row);
    last = row.meet;
  }
  return [...recent, ...perMeet];
}

type ClubCursor = { done: string[]; spelling: string | null; cursor: string | null };

function clubCursor(cursor: string | null): ClubCursor {
  if (cursor === null) return { done: [], spelling: null, cursor: null };
  try {
    const parsed: unknown = JSON.parse(cursor);
    if (Array.isArray(parsed) && parsed.length === 4) {
      const [family, done, spelling, cursor]: unknown[] = parsed;
      if (family === 'club' && isStringList(done) && typeof spelling === 'string' && isStringOrNull(cursor)) return { done, spelling, cursor };
    }
  } catch {
  }
  return { done: [], spelling: null, cursor };
}

const encodeClubCursor = (done: readonly string[], spelling: string, cursor: string | null) => JSON.stringify(['club', done, spelling, cursor]);

export const clubAthletes = premiumQuery('reference:clubAthletes', {
  args: { club: v.string(), cursor: athleteCursor },
  handler: async (ctx, args) => {
    requireNonEmpty('club', args.club);
    const spellings = await clubSpellings(ctx, args.club);
    if (args.cursor !== undefined) {
      const at = clubCursor(args.cursor);
      const done = new Set(at.done);
      const current = at.spelling !== null && spellings.includes(at.spelling) && !done.has(at.spelling) ? at.spelling : spellings.find((s) => !done.has(s));
      if (current === undefined) return { json: '[]', cursor: args.cursor ?? 'done', isDone: true };
      const cursor = current === (at.spelling ?? spellings[0]) ? at.cursor : null;
      const page = await ctx.db
        .query('athletes')
        .withIndex('by_club', (q) => q.eq('club', current))
        .paginate({ cursor, numItems: ATHLETE_PAGE_SIZE });
      const json = JSON.stringify(await clubAthleteRows(ctx, page.page, ATHLETE_PAGE_SIZE));
      if (!page.isDone) return { json, cursor: encodeClubCursor(at.done, current, page.continueCursor), isDone: false };
      const finished = [...at.done, current];
      const next = spellings.find((s) => !finished.includes(s));
      if (next === undefined) return { json, cursor: encodeClubCursor(finished, current, page.continueCursor), isDone: true };
      return { json, cursor: encodeClubCursor(finished, next, null), isDone: false };
    }
    const budget: ReadBudget = { ranges: INDEX_RANGES_ONE_QUERY_MAY_READ, docs: UNPAGED_CLUB_DOC_BUDGET };
    const rows = await unpagedClubAthletes(ctx, spellings, budget);
    return await clubAthleteRows(ctx, rows, budget.ranges);
  },
});

export const MAX_CLUB_MEETS = 900;
const CLUB_MEET_LOOKUP_BATCH = 100;
const CLUB_MEET_LOOKUP_RANGES = 2 + SHOWN_RESULT_RANGES;

type ClubMeetRow = {
  meet: string;
  date: string | null;
  status: MeetStatus | null;
  has_results: boolean;
};

async function clubMeetNames(ctx: QueryCtx, spellings: readonly string[], budget: ClubMeetsBudget): Promise<{ names: string[]; complete: boolean }> {
  const names = new Set<string>();
  for (const club of spellings) {
    let last: string | null = null;
    for (;;) {
      if (budget.ranges <= 0) return { names: [...names], complete: false };
      const before: string | null = last;
      budget.ranges -= 1;
      const row: Doc<'athletes'> | null = await ctx.db
        .query('athletes')
        .withIndex('by_club_and_meet', (q) => (before === null ? q.eq('club', club) : q.eq('club', club).lt('meet', before)))
        .order('desc')
        .first();
      if (!row) break;
      if (!names.has(row.meet) && names.size >= MAX_CLUB_MEETS) return { names: [...names], complete: false };
      names.add(row.meet);
      last = row.meet;
    }
  }
  return { names: [...names], complete: true };
}

type ClubMeetsBudget = { ranges: number; short: boolean };

async function meetHasResults(ctx: QueryCtx, meet: string, budget: ClubMeetsBudget): Promise<boolean> {
  budget.ranges -= 1;
  for (const title of await meetResultTitles(ctx, meet)) {
    if (budget.ranges < SHOWN_RESULT_RANGES) {
      budget.short = true;
      return false;
    }
    budget.ranges -= SHOWN_RESULT_RANGES;
    const { row, ranges } = await shownResultOfMeetWithRanges(ctx, title);
    budget.ranges += SHOWN_RESULT_RANGES - ranges;
    if (row !== null) return true;
  }
  return false;
}

async function clubMeetRow(ctx: QueryCtx, meet: string, budget: ClubMeetsBudget): Promise<ClubMeetRow | null> {
  budget.ranges -= 1;
  const row = await meetByName(ctx, meet);
  if (row && isPlaceholderMeet(row)) return null;
  const has_results = row?.status === 'upcoming' ? false : await meetHasResults(ctx, meet, budget);
  return { meet, date: row ? paddedDate(row.startDate) : null, status: row?.status ?? null, has_results };
}

function nameYear(meet: string): number {
  const match = /^\s*(\d{4})\b/.exec(meet);
  return match ? Number(match[1]) : -1;
}

function newestMeetFirst(a: ClubMeetRow, b: ClubMeetRow): number {
  if (a.date !== b.date) {
    if (a.date === null) return 1;
    if (b.date === null) return -1;
    return a.date < b.date ? 1 : -1;
  }
  return nameYear(b.meet) - nameYear(a.meet) || compareCollated(a.meet, b.meet);
}

export const clubMeets = premiumQuery('reference:clubMeets', {
  args: { club: v.string() },
  handler: async (ctx, args) => {
    requireNonEmpty('club', args.club);
    const spellings = await clubSpellings(ctx, args.club);
    const budget: ClubMeetsBudget = { ranges: INDEX_RANGES_ONE_QUERY_MAY_READ, short: false };
    const { names, complete } = await clubMeetNames(ctx, spellings, budget);
    names.sort((a, b) => nameYear(b) - nameYear(a) || compareCollated(b, a));
    const meets: ClubMeetRow[] = [];
    let described = 0;
    while (described < names.length) {
      const affordable = Math.min(CLUB_MEET_LOOKUP_BATCH, Math.floor(budget.ranges / CLUB_MEET_LOOKUP_RANGES));
      if (affordable === 0) break;
      const batch = names.slice(described, described + affordable);
      const rows = await Promise.all(batch.map((meet) => clubMeetRow(ctx, meet, budget)));
      for (const row of rows) if (row) meets.push(row);
      described += batch.length;
    }
    return { meets: meets.sort(newestMeetFirst), truncated: !complete || budget.short || described < names.length };
  },
});

export const wsoAthletes = premiumQuery('reference:wsoAthletes', {
  args: { wso: v.string(), cursor: athleteCursor },
  handler: async (ctx, args) => {
    requireNonEmpty('wso', args.wso);
    const row = (r: Doc<'athletes'>) => ({ ...clubAthleteRow(r), wso: args.wso });
    const rows = ctx.db.query('athletes').withIndex('by_wso', (q) => q.eq('wso', args.wso));
    if (args.cursor !== undefined) {
      const page = await rows.paginate({ cursor: args.cursor, numItems: ATHLETE_PAGE_SIZE });
      return { json: JSON.stringify(page.page.sort(namesDescending).map(row)), cursor: page.continueCursor, isDone: page.isDone };
    }
    const recent = await rows.order('desc').take(UNPAGED_WSO_ATHLETE_LIMIT);
    return { json: JSON.stringify(recent.sort(namesDescending).map(row)) };
  },
});

export const clubMeetStats = premiumQuery('reference:clubMeetStats', {
  args: { club: v.string(), meet: v.string() },
  handler: async (ctx, { club, meet }) => {
    requireNonEmpty('club', club);
    requireNonEmpty('meet', meet);
    const statsView = await readFreshView(ctx, meetKey(meet, 'stats'));
    if (statsView) {
      const { rows, club_counts } = readStatsViewItems(await statsView.items(isAnything));
      const key = clubKey(club);
      const count = club_counts.filter(([name]) => clubKey(name) === key).reduce((sum, [, n]) => sum + n, 0);
      return clubStats(rows, club, count);
    }
    const [rows, roster] = await Promise.all([
      computeStatsRows(ctx, meet, club),
      readAll(
        ctx.db
          .query('athletes')
          .withIndex('by_meet', (q) => q.eq('meet', meet)),
        MEET_ROSTER_MAX,
        'athletes of one meet',
      ),
    ]);
    return clubStats(rows, club, clubAthleteCount(roster, club));
  },
});

export const wsoMeetStats = premiumQuery('reference:wsoMeetStats', {
  args: { wso: v.string(), meet: v.string() },
  handler: async (ctx, { wso, meet }) => {
    requireNonEmpty('wso', wso);
    requireNonEmpty('meet', meet);
    const roster = await readAll(
      ctx.db
        .query('athletes')
        .withIndex('by_meet', (q) => q.eq('meet', meet)),
      MEET_ROSTER_MAX,
      'athletes of one meet',
    );
    const statsView = await readFreshView(ctx, meetKey(meet, 'stats'));
    const rows = statsView ? readStatsViewItems(await statsView.items(isAnything)).rows : await computeStatsRowsOfWso(ctx, meet, wso);
    return wsoStats(rows, roster, wso);
  },
});
