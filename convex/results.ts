import { RESULTS_VIEW_FORMAT, withPerformanceIds } from './lib/performances';
import type { Doc } from './_generated/dataModel';
import { meetOfResultTitle, meetResultTitles } from './lib/meetReads';
import { isListOf, isPairOf, isRecord, isString, isStringList, parsedAs, itemAt } from './lib/json';
import { STANDARDS_MAX, readAll } from './lib/boundedRead';
import { v } from 'convex/values';
import { checkPass, premiumQuery, premiumRead } from './lib/access';
import { chunks, mapLimited } from './lib/concurrency';
import { revalidated, revalidatedText } from './lib/etag';
import { action, internalQuery, query, type QueryCtx } from './_generated/server';
import { internal } from './_generated/api';
import { canadianLifters } from './lib/wchLifters';
import { WCH_FEDERATION, WCH_ID_PREFIX } from './lib/wch';
import { historyRows, latestMeetBests, readSummaries, type Mark, type Summary } from './lib/history';
import { addBests, type Candidate, checkLeaderboardArgs, fromCompactRow, isAskedFederation, type LeaderboardRow, leaderboardRow, monthSlices, parseCompactRows, pruneBests, rankBests, type RankedFields, toCompactRow, readCompactRow } from './lib/leaderboard';
import { askedGroup, checkGroupDates } from './lib/group';
import { ALL_TIME, GROUP_MEDAL_MEMBERS, readGroup, readGroupMedals } from './lib/groupReads';
import { type GroupLifter, type GroupYear, groupYears as yearsOfGroup, medalsByYear, topLifters } from './lib/groupStats';
import { countedLifterOf, soleLifter } from './lib/lifterKeys';
import { checkEliteArgs, type EliteAnswer, type EliteMember, type EliteRegistration, type EliteStandard, isLinkedMemberOrNull, isMemberOf, latestRegistration, type LinkedMember, type MemberResult, ownerOfResult, peopleOfNumber, rankAll, standardTables, withoutLotNumberRepeats } from './lib/elite';
import { byNameThenNewest, computeMeetResults } from './lib/meetData';
import { editionSummaries, newestEditionFirst, type EditionSummary } from './lib/meetSummary';
import { editionMedals, needsRoster, type EditionMedals } from './lib/placings';
import { divisionNamesItsClass } from './lib/medals';
import { takeWithinBudget, tooLargeToRead, type DocumentBudget } from './lib/readBudget';
import {
  athleteResults,
  choiceOf,
  choicesInOrder,
  hasResults,
  lifterById,
  lifterCard,
  holderOfNumber,
  lifterOfEntry,
  liftersOfEntries,
  requestedLifters,
  newestFirst,
  registrationsOfMember,
  rowsByLifter,
  rowsOfLifter,
  unlinked,
  type AthleteAnswer,
  type AthleteResults,
} from './lib/lifterHistory';
import { cleanNameList, distinctNameKeys, newestSpelling, normalizeName } from './lib/names';
import {
  bestsSince,
  hasAnyBest,
  isApiLiftingResults,
  namedBests,
  toApiLiftingResult,
  ZERO_BESTS,
  type ApiLiftingResult,
  type NamedBests,
  type YearBests,
} from './lib/results';
import { compareBytes } from './lib/sort';
import { datedSearch, exactSearchAnswer, readShownHistories, suggestedNames, type Histories, type SearchAnswer } from './lib/nameSearch';
import { DEFAULT_FEDERATION, federationFilter, federationOfRow, filterFor, includeFederationsArg, isShownByDefault } from './lib/federations';
import { federationOfSiteId } from './lib/sport80Sites';
import { athleteChoice, selectAthlete, type AthleteChoice } from './lib/athleteChoice';
import { selectWrapped, wrappedChoices, wrappedPeople, wrappedRequest, type WrappedAnswer } from './lib/wrapped';
import { meetKey } from './lib/viewKeys';
import { readFreshView } from './lib/views';
import { apiError, requireIsoDate, requireNameList, requireNonEmpty, requirePresentIsoDate, requireTextList } from './lib/validation';
import { groupBy } from './lib/groupBy';
import { FIRST_WRAPPED_YEAR, LAST_WRAPPED_YEAR } from './lib/requestLimits';

export const MAX_LIMIT_PER_NAME = 200;

export const LEADERBOARD_PAGE_SIZE = 2000;
export const LEADERBOARD_CONCURRENCY = 8;
export const LEADERBOARD_MAX_PAGES = 50;

const metricArg = v.union(v.literal('total'), v.literal('snatch'), v.literal('cj'), v.literal('sinclair'), v.literal('qpoints'));
const genderArg = v.union(v.literal('Men'), v.literal('Women'));

export type LeaderboardPage = { json: string; isDone: boolean; continueCursor: string };

export const leaderboardPage = internalQuery({
  args: { start: v.string(), end: v.string(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { start, end, cursor }): Promise<LeaderboardPage> => {
    const result = await ctx.db
      .query('lifting_results')
      .withIndex('by_date', (q) => q.gte('date', start).lte('date', end))
      .paginate({ cursor, numItems: LEADERBOARD_PAGE_SIZE });
    return {
      json: JSON.stringify(result.page.map((row) => toCompactRow(toApiLiftingResult(row)))),
      isDone: result.isDone,
      continueCursor: result.continueCursor,
    };
  },
});

export type LeaderboardAnswer = { rows: LeaderboardRow[]; federations: string[] };

export type GroupLeaderboardAnswer = { rows: string; federations: string[] };

export const leaderboard = action({
  args: {
    from: v.string(),
    to: v.string(),
    by: metricArg,
    gender: v.optional(genderArg),
    category: v.optional(v.string()),
    division: v.optional(v.string()),
    federation: v.optional(v.string()),
    adaptive: v.optional(v.boolean()),
    limit: v.optional(v.number()),
    club: v.optional(v.string()),
    wso: v.optional(v.string()),
    pass: v.optional(v.string()),
  },
  handler: async (ctx, { pass, ...args }): Promise<LeaderboardAnswer | GroupLeaderboardAnswer> => {
    checkPass('results:leaderboard', pass, await ctx.runQuery(internal.accessPass.passes, {}));
    const { from, to, by, limit, group, filters } = checkLeaderboardArgs(args);
    const best = new Map<string, Candidate>();
    const federations = new Set<string>();
    const rank = (rows: readonly RankedFields[]) => {
      for (const row of rows) federations.add(row.federation);
      addBests(best, rows, by, filters);
      pruneBests(best, limit);
    };
    const readSlice = async ([start, end]: [string, string]) => {
      let cursor: string | null = null;
      for (let pages = 0; pages < LEADERBOARD_MAX_PAGES; pages++) {
        const page: LeaderboardPage = await ctx.runQuery(internal.results.leaderboardPage, { start, end, cursor });
        rank(parseCompactRows(page.json));
        if (page.isDone) return;
        cursor = page.continueCursor;
      }
      throw apiError(500, `results from ${start} to ${end} did not finish within ${LEADERBOARD_MAX_PAGES} pages`);
    };
    if (group === null) await mapLimited(monthSlices(from, to), LEADERBOARD_CONCURRENCY, readSlice);
    else rank((await readGroup(ctx, group, { from, to })).map(({ row }) => row));
    const rows = rankBests(best.values(), limit).map(leaderboardRow);
    const shown = [...federations].filter((federation) => federation.trim() !== '' && (isShownByDefault(federation) || isAskedFederation(filters, federation))).sort(compareBytes);
    return group === null ? { rows, federations: shown } : { rows: JSON.stringify(rows), federations: shown };
  },
});

export type GroupYearsAnswer = { years: GroupYear[]; top_lifters: GroupLifter[] | null };

export const groupYears = action({
  args: {
    club: v.optional(v.string()),
    wso: v.optional(v.string()),
    from: v.optional(v.string()),
    to: v.optional(v.string()),
    medals: v.optional(v.boolean()),
    topLifters: v.optional(v.boolean()),
    pass: v.optional(v.string()),
  },
  handler: async (ctx, { pass, medals, topLifters: withTopLifters, ...args }): Promise<GroupYearsAnswer> => {
    checkPass('results:groupYears', pass, await ctx.runQuery(internal.accessPass.passes, {}));
    const group = askedGroup(args);
    if (group === null) throw apiError(400, 'club or wso is required');
    checkGroupDates(args);
    const results = await readGroup(ctx, group, { from: args.from ?? ALL_TIME.from, to: args.to ?? ALL_TIME.to });
    const won = medals === true ? medalsByYear(await readGroupMedals(ctx, results, pass, { from: args.from, to: args.to })) : null;
    return { years: yearsOfGroup(results, won), top_lifters: withTopLifters === true ? topLifters(results) : null };
  },
});

export const ELITE_REGISTRATION_PAGE_SIZE = 2000;
export const ELITE_MAX_REGISTRATION_PAGES = 50;
export const ELITE_MEMBER_BATCH = 100;
export const ELITE_HISTORY_BATCH = 50;
export const ELITE_CONCURRENCY = 8;

export const eliteRegistrations = internalQuery({
  args: { wso: v.string(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { wso, cursor }): Promise<LeaderboardPage> => {
    const page = await ctx.db
      .query('athletes')
      .withIndex('by_wso', (q) => q.eq('wso', wso))
      .paginate({ cursor, numItems: ELITE_REGISTRATION_PAGE_SIZE });
    return { json: JSON.stringify([...new Set(page.page.map((row) => row.memberId))]), isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

export const eliteMembers = internalQuery({
  args: { memberIds: v.array(v.string()) },
  handler: async (ctx, { memberIds }): Promise<string> => {
    const meetDates = new Map<string, Promise<string>>();
    const meetDate = (meet: string) => {
      let date = meetDates.get(meet);
      if (date === undefined) {
        date = ctx.db
          .query('meets')
          .withIndex('by_name', (q) => q.eq('name', meet))
          .first()
          .then((row) => row?.startDate ?? '');
        meetDates.set(meet, date);
      }
      return date;
    };
    const members = await Promise.all(
      memberIds.map(async (memberId): Promise<[string, { member: EliteMember; lifter: string | null }][]> => {
        const [rows, holder] = await Promise.all([registrationsOfMember(ctx, memberId), holderOfNumber(ctx, memberId)]);
        const registrations = await Promise.all(
          rows.map(async (row): Promise<EliteRegistration> => ({
            name: row.name,
            wso: row.wso ?? '',
            gender: row.gender,
            age: row.age,
            meet: row.meet,
            meetDate: await meetDate(row.meet),
            created: row._creationTime,
          })),
        );
        return peopleOfNumber(memberId, registrations, holder).flatMap((person): [string, { member: EliteMember; lifter: string | null }][] => {
          const member = latestRegistration(person.registrations);
          return member === null ? [] : [[memberId, { member, lifter: person.lifter }]];
        });
      }),
    );
    return JSON.stringify(members.flat());
  },
});

export type EliteNameResults = { sole: string | null; linked: boolean; rows: unknown[] };

const isEliteNameResults = (value: unknown): value is EliteNameResults =>
  isRecord(value) && (value.sole === null || typeof value.sole === 'string') && typeof value.linked === 'boolean' && Array.isArray(value.rows);

export const eliteResults = internalQuery({
  args: { keys: v.array(v.string()), from: v.string(), to: v.string() },
  handler: async (ctx, { keys, from, to }): Promise<string> => {
    const histories = await readShownHistories(ctx, keys, isShownByDefault);
    const pairs = [...histories].map(([key, rows]): [string, EliteNameResults] => [
      key,
      {
        sole: soleLifter(rows),
        linked: rows.some((row) => row.lifter_id !== undefined),
        rows: rows.filter((row) => row.federation === 'USAW' && row.date >= from && row.date <= to).map(toCompactRow),
      },
    ]);
    return JSON.stringify(pairs);
  },
});

export const eliteStandards = internalQuery({
  args: {},
  handler: async (ctx): Promise<EliteStandard[]> =>
    (await readAll(ctx.db.query('standards'), STANDARDS_MAX, 'standards'))
      .filter((row) => federationOfRow(row.federation) === DEFAULT_FEDERATION)
      .map(({ ageCategory, gender, weightClass, standardA }) => ({ ageCategory, gender, weightClass, standardA })),
});


const eliteMethodArg = v.union(v.literal('percentA'), v.literal('qpoints'), v.literal('qmasters'), v.literal('sinclair'));

export const wsoElite = action({
  args: {
    wso: v.string(),
    from: v.string(),
    to: v.string(),
    methods: v.optional(
      v.object({
        overall: v.optional(eliteMethodArg),
        youth: v.optional(eliteMethodArg),
        junior: v.optional(eliteMethodArg),
        senior: v.optional(eliteMethodArg),
        masters: v.optional(eliteMethodArg),
      }),
    ),
    pass: v.optional(v.string()),
  },
  handler: async (ctx, { pass, ...args }): Promise<EliteAnswer> => {
    checkPass('results:wsoElite', pass, await ctx.runQuery(internal.accessPass.passes, {}));
    const { wso, from, to, methods } = checkEliteArgs(args);

    const memberIds = new Set<string>();
    let cursor: string | null = null;
    for (let pages = 0; ; pages++) {
      if (pages === ELITE_MAX_REGISTRATION_PAGES) throw apiError(500, `${wso}'s registrations did not finish within ${ELITE_MAX_REGISTRATION_PAGES} pages`);
      const page: LeaderboardPage = await ctx.runQuery(internal.results.eliteRegistrations, { wso, cursor });
      for (const id of parsedAs(page.json, isStringList, 'a page of registrations')) memberIds.add(id);
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
    if (memberIds.size === 0) throw apiError(404, `No registrations found for WSO "${wso}"`);

    const looked = await mapLimited(chunks([...memberIds], ELITE_MEMBER_BATCH), ELITE_CONCURRENCY, async (ids) =>
      parsedAs(await ctx.runQuery(internal.results.eliteMembers, { memberIds: ids }), isListOf(isPairOf(isString, isLinkedMemberOrNull)), 'a batch of members'),
    );
    const members: LinkedMember[] = looked
      .flat()
      .flatMap(([memberId, linked]) =>
        linked === null || !isMemberOf(linked.member, wso) ? [] : [{ memberKey: `${memberId}\u0000${normalizeName(linked.member.name)}`, ...linked }],
      );
    const membersByKey = groupBy(members, ({ member }) => normalizeName(member.name));

    const [standards, read] = await Promise.all([
      ctx.runQuery(internal.results.eliteStandards, {}),
      mapLimited(chunks([...membersByKey.keys()], ELITE_HISTORY_BATCH), ELITE_CONCURRENCY, async (keys) =>
        parsedAs(await ctx.runQuery(internal.results.eliteResults, { keys, from, to }), isListOf(isPairOf(isString, isEliteNameResults)), 'a batch of results'),
      ),
    ]);
    const results: (MemberResult & { memberKey: string })[] = [];
    for (const [key, { sole, linked, rows }] of read.flat()) {
      const named = withoutLotNumberRepeats(membersByKey.get(key) ?? [], sole);
      for (const compact of rows) {
        const row = fromCompactRow(readCompactRow(compact));
        const owner = ownerOfResult(named, row, sole, linked);
        if (owner) results.push({ row, memberKey: owner.memberKey, member: owner.member });
      }
    }

    const soleOf = new Map(read.flat().map(([key, { sole }]) => [key, sole]));
    const people = [...membersByKey].flatMap(([key, namesakes]) => withoutLotNumberRepeats(namesakes, soleOf.get(key) ?? null));
    return { wso, from, to, members: people.length, ...rankAll(results, methods, standardTables(standards)) };
  },
});

export const byMeet = premiumQuery('results:byMeet', {
  args: { meet: v.string(), ifNoneMatch: v.optional(v.string()) },
  handler: async (ctx, { meet, ifNoneMatch }) => {
    requireNonEmpty('meet', meet);
    const view = await readFreshView(ctx, meetKey(meet, 'results'));
    if (view?.meta === RESULTS_VIEW_FORMAT) return await revalidatedText(view.etag, view.json, ifNoneMatch);
    if (view) return revalidated(withPerformanceIds(parsedAs(await view.json(), isApiLiftingResults, 'meet results')), ifNoneMatch);
    return revalidated(await computeMeetResults(ctx, meet), ifNoneMatch);
  },
});

export const MAX_MEDAL_MEETS = 10;
export const MAX_SUMMARY_MEETS = 4;
export const MEET_ROWS_READ_BUDGET = 30000;

async function rowsWithinBudget<T>(budget: DocumentBudget, meets: readonly string[], take: (limit: number) => Promise<T[]>): Promise<T[]> {
  const rows = await takeWithinBudget(budget, take);
  if (rows === null) throw apiError(413, tooLargeToRead(meets), { max: MEET_ROWS_READ_BUDGET });
  return rows;
}

async function resultRowsOfTitles(ctx: QueryCtx, titles: readonly string[], budget: DocumentBudget, meets: readonly string[]): Promise<ApiLiftingResult[]> {
  const rows: ApiLiftingResult[] = [];
  for (const title of titles) {
    const docs = await rowsWithinBudget(budget, meets, (limit) =>
      ctx.db
        .query('lifting_results')
        .withIndex('by_meet', (q) => q.eq('meet', title))
        .take(limit),
    );
    rows.push(...docs.filter((doc) => isShownByDefault(doc.federation)).map(toApiLiftingResult));
  }
  return rows;
}

async function titlesSpelledLike(ctx: QueryCtx, meets: readonly string[]): Promise<string[]> {
  const titles = new Set<string>();
  for (const meet of meets) {
    const key = normalizeName(meet);
    for (const title of await meetResultTitles(ctx, meet)) if (normalizeName(title) === key) titles.add(title);
  }
  return [...titles];
}

export const groupMedals = premiumQuery('results:groupMedals', {
  args: {
    meets: v.array(v.string()),
    members: v.array(v.union(v.string(), v.object({ name: v.string(), lifter: v.union(v.string(), v.null()) }))),
    from: v.optional(v.string()),
    to: v.optional(v.string()),
  },
  handler: async (ctx, { meets, members, ...dates }): Promise<EditionMedals[]> => {
    checkGroupDates(dates);
    requireTextList('meets', meets, MAX_MEDAL_MEETS);
    requireTextList('members', members.map((member) => typeof member === 'string' ? member : member.name), GROUP_MEDAL_MEMBERS);
    const lifterIds = members.flatMap((member) => typeof member === 'string' || member.lifter === null ? [] : [member.lifter]);
    if (lifterIds.length) requireTextList('lifters', lifterIds, GROUP_MEDAL_MEMBERS);
    const budget: DocumentBudget = { left: MEET_ROWS_READ_BUDGET };
    const results = await resultRowsOfTitles(ctx, await titlesSpelledLike(ctx, meets), budget, meets);
    const roster: Doc<'athletes'>[] = [];
    if (needsRoster(results)) {
      const entered = await Promise.all(meets.map((meet) => meetOfResultTitle(ctx, meet)));
      for (const meet of new Set([...meets, ...entered.filter((meet) => meet !== null)])) {
        roster.push(
          ...(await rowsWithinBudget(budget, meets, (limit) =>
            ctx.db
              .query('athletes')
              .withIndex('by_meet', (q) => q.eq('meet', meet))
              .take(limit),
          )),
        );
      }
    }
    const classless = new Set(results.filter((row) => !divisionNamesItsClass(row.age)).map((row) => normalizeName(row.name)));
    const candidates = roster.filter((row) => classless.has(normalizeName(row.name)));
    const lifters = await liftersOfEntries(ctx, candidates);
    return editionMedals(results, candidates.map((row) => ({ ...row, lifter: lifters.get(row) })), members, dates);
  },
});

export const meetSummaries = premiumQuery('results:meetSummaries', {
  args: { meets: v.array(v.string()) },
  handler: async (ctx, { meets }): Promise<EditionSummary[]> => {
    requireTextList('meets', meets, MAX_SUMMARY_MEETS);
    const budget: DocumentBudget = { left: MEET_ROWS_READ_BUDGET };
    const summaries: EditionSummary[] = [];
    for (const meet of new Set(meets)) {
      const rows = await resultRowsOfTitles(ctx, await meetResultTitles(ctx, meet), budget, [meet]);
      rows.sort(byNameThenNewest);
      summaries.push(...editionSummaries(meet, rows));
    }
    return summaries.sort(newestEditionFirst);
  },
});

function since(history: readonly ApiLiftingResult[], cutoff: string): ApiLiftingResult[] {
  const rows: ApiLiftingResult[] = [];
  for (const row of history) {
    if (row.date < cutoff) break;
    rows.push(row);
  }
  return rows;
}

export function answerByNames(histories: Histories, latestOnly: boolean, limit: number | undefined): string {
  const rows: ApiLiftingResult[] = [];
  for (const history of histories.values()) {
    let kept = history;
    if (latestOnly && kept.length > 0) kept = kept.filter((row) => row.date === itemAt(history, 0).date);
    if (limit !== undefined) kept = kept.slice(0, limit);
    rows.push(...kept);
  }
  return JSON.stringify(newestFirst(rows));
}

export function answerRecent(histories: Histories, cutoff: string): string {
  const rows: ApiLiftingResult[] = [];
  for (const history of histories.values()) rows.push(...since(history, cutoff));
  return JSON.stringify(newestFirst(rows));
}

export function answerBests(summaries: Map<string, Summary>, names: readonly string[], cutoff: string): NamedBests[] {
  const bestByKey = new Map<string, YearBests>();
  for (const [key, { marks }] of summaries) {
    const bests = bestsSince(marks, cutoff);
    if (bests) bestByKey.set(key, bests);
  }
  return namedBests(names, bestByKey);
}

export type NamedBestsOrLatest = NamedBests & { latest?: true };

export function answerBestsOrLatest(summaries: Map<string, Summary>, names: readonly string[], cutoff: string): NamedBestsOrLatest[] {
  return answerBests(summaries, names, cutoff).map((row) => {
    if (hasAnyBest(row)) return row;
    const summary = summaries.get(normalizeName(row.name));
    if (summary?.sharedName) return row;
    const latest = summary?.latest ?? [];
    return { ...row, ...(latestMeetBests(latest) ?? ZERO_BESTS), latest: true };
  });
}

export function answerYearBests(marks: readonly Mark[], cutoff: string): YearBests {
  return bestsSince(marks, cutoff) ?? ZERO_BESTS;
}

export function answerLatest(summaries: Map<string, Summary>, limit: number | undefined): string {
  const rows: ApiLiftingResult[] = [];
  for (const { latest } of summaries.values()) rows.push(...(limit === undefined ? latest : latest.slice(0, limit)));
  return JSON.stringify(newestFirst(rows));
}

function checkLimit(limit: number | undefined): void {
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= MAX_LIMIT_PER_NAME)) {
    throw apiError(400, `limit_per_name must be between 1 and ${MAX_LIMIT_PER_NAME}`);
  }
}

const LIFTER_CARD_CONCURRENCY = 8;

export const byNames = premiumQuery('results:byNames', {
  args: {
    names: v.array(v.string()),
    memberships: v.optional(v.array(v.object({ name: v.string(), memberId: v.string() }))),
    latestOnly: v.optional(v.boolean()),
    limitPerName: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const names = cleanNameList(args.names);
    requireNameList(names);
    checkLimit(args.limitPerName);
    const keys = distinctNameKeys(names);
    if (args.latestOnly) return { json: answerLatest(await readSummaries(ctx, keys, 'latest'), args.limitPerName) };
    const histories = await readShownHistories(ctx, keys, isShownByDefault);
    const json = answerByNames(histories, false, args.limitPerName);
    if (!args.memberships?.length) return { json };
    return { json, lifter_matches: await requestedLifters(ctx, histories, args.memberships) };
  },
});

export const recent = premiumQuery('results:recent', {
  args: { names: v.array(v.string()), cutoffDate: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const names = cleanNameList(args.names);
    requireNameList(names);
    const cutoff = requirePresentIsoDate('cutoff_date', args.cutoffDate);
    return { json: answerRecent(await readShownHistories(ctx, distinctNameKeys(names), isShownByDefault), cutoff) };
  },
});

export const yearBests = premiumQuery('results:yearBests', {
  args: { name: v.string(), cutoffDate: v.optional(v.string()) },
  handler: async (ctx, args): Promise<YearBests> => {
    requireNonEmpty('name', args.name);
    const cutoff = requirePresentIsoDate('cutoff_date', args.cutoffDate);
    const key = normalizeName(args.name);
    return answerYearBests((await readSummaries(ctx, [key])).get(key)?.marks ?? [], cutoff);
  },
});

export const bests = premiumQuery('results:bests', {
  args: { names: v.array(v.string()), cutoffDate: v.optional(v.string()), latestWhenEmpty: v.optional(v.boolean()) },
  handler: async (ctx, args): Promise<NamedBests[] | NamedBestsOrLatest[]> => {
    const names = cleanNameList(args.names);
    requireNameList(names);
    const cutoff = requirePresentIsoDate('cutoff_date', args.cutoffDate);
    const summaries = await readSummaries(ctx, distinctNameKeys(names));
    if (args.latestWhenEmpty) return answerBestsOrLatest(summaries, names, cutoff);
    return answerBests(summaries, names, cutoff);
  },
});

export const athlete = premiumQuery('results:athlete', {
  args: {
    name: v.string(),
    lifter: v.optional(v.string()),
    membership: v.optional(v.string()),
    other: v.optional(v.boolean()),
    cutoffDate: v.optional(v.string()),
    includeFederations: includeFederationsArg,
  },
  handler: async (ctx, args): Promise<AthleteAnswer> => {
    requireNonEmpty('name', args.name);
    requireIsoDate('cutoff_date', args.cutoffDate);
    const shown = federationFilter(args.includeFederations);
    const year = new Date(Date.now()).getUTCFullYear();
    const nameKey = normalizeName(args.name);
    const sport80Answer = async (athleteId: string) => {
      if (!shown(federationOfSiteId(athleteId))) throw apiError(404, `no lifter ${athleteId} among the federations asked for`);
      const [lifter, rows] = await Promise.all([lifterById(ctx, athleteId), rowsOfLifter(ctx, athleteId, [nameKey])]);
      return athleteResults(lifterCard(athleteId, lifter, rows, year), rows, args.cutoffDate);
    };
    let memberWithoutResults: { id: string; answer: AthleteResults } | null = null;
    if (args.lifter !== undefined) {
      requireNonEmpty('lifter', args.lifter);
      if (!args.lifter.startsWith(WCH_ID_PREFIX)) return await sport80Answer(args.lifter);
      if (!shown(WCH_FEDERATION)) throw apiError(404, 'Canadian lifter not found');
    } else if (args.other !== true && args.membership !== undefined) {
      const member = await lifterOfEntry(ctx, { memberId: args.membership, name: args.name });
      if (member !== null && shown(federationOfSiteId(member))) {
        const own = await sport80Answer(member);
        if (hasResults(own)) return own;
        memberWithoutResults = { id: member, answer: own };
      }
    }
    const cached = args.lifter === undefined ? (await readShownHistories(ctx, [nameKey], shown)).get(nameKey) ?? [] : [];
    const canada = args.lifter !== undefined || cached.some((row) => row.federation === WCH_FEDERATION)
      ? await canadianLifters(await historyRows(ctx, nameKey))
      : null;
    const history = canada ? newestFirst([...cached.filter((row) => row.federation !== WCH_FEDERATION), ...canada.results]) : cached;
    if (memberWithoutResults !== null) {
      const { id, answer } = memberWithoutResults;
      const unclaimed = history.filter((row) => (countedLifterOf(row) ?? id) === id);
      return unclaimed.length > 0 ? athleteResults(null, unclaimed, args.cutoffDate) : answer;
    }
    if (args.other === true && args.lifter === undefined) return athleteResults(null, history.filter(unlinked), args.cutoffDate);
    const byLifter = rowsByLifter(history);
    const answer = async (id: string) => {
      if (!id.startsWith(WCH_ID_PREFIX)) return await sport80Answer(id);
      const card = canada?.cards.get(id);
      const rows = byLifter.get(id);
      if (!card || !rows) throw apiError(404, 'Canadian lifter not found');
      return athleteResults(card, rows, args.cutoffDate);
    };
    if (args.lifter !== undefined) return await answer(args.lifter);
    const otherResults = history.filter(unlinked).length;
    const [only] = byLifter.keys();
    if (only === undefined) return athleteResults(null, history, args.cutoffDate);
    if (byLifter.size === 1 && otherResults === 0) return await answer(only);
    const choices = await mapLimited([...byLifter], LIFTER_CARD_CONCURRENCY, async ([id, rows]) => {
      const card = canada?.cards.get(id) ?? lifterCard(id, await lifterById(ctx, id), rows, year);
      return choiceOf(card, rows);
    });
    return { kind: 'choose', name: newestSpelling(history) ?? args.name, lifters: choicesInOrder(choices), other_results: otherResults };
  },
});

export const search = query({
  args: {
    query: v.string(),
    startDate: v.optional(v.string()),
    endDate: v.optional(v.string()),
    pass: v.optional(v.string()),
    includeFederations: includeFederationsArg,
  },
  handler: async (ctx, args): Promise<SearchAnswer & { choice: AthleteChoice | null }> => {
    requireNonEmpty('query', args.query);
    requireIsoDate('start_date', args.startDate);
    requireIsoDate('end_date', args.endDate);
    const shown = filterFor(args.includeFederations);

    if (args.startDate === undefined || args.endDate === undefined) {
      return { matched_name: null, suggestions: await suggestedNames(ctx, args.query, shown), results: [], truncated: false, choice: null };
    }
    await premiumRead(ctx, 'results:search', args.pass);
    if (args.endDate < args.startDate) throw apiError(400, 'end_date must not be before start_date');
    const { answer } = await datedSearch(ctx, args.query, args.startDate, args.endDate, { shown });
    return { ...answer, choice: athleteChoice(answer) };
  },
});

export const WRAPPED_FALLBACK_NAMES = 100;

export const wrapped = query({
  args: { query: v.string(), year: v.number(), picked: v.optional(v.boolean()) },
  handler: async (ctx, args): Promise<WrappedAnswer> => {
    requireNonEmpty('query', args.query);
    if (!Number.isInteger(args.year) || args.year < FIRST_WRAPPED_YEAR || args.year > LAST_WRAPPED_YEAR) {
      throw apiError(400, 'year must be a four-digit year');
    }
    const request = wrappedRequest(args.query, args.year, args.picked === true);
    const start = `${args.year}-01-01`;
    const end = `${args.year}-12-31`;
    const { answer, histories } = await datedSearch(ctx, request.name, start, end, {
      exactOnly: args.picked === true,
      fallbackNames: WRAPPED_FALLBACK_NAMES,
      fallbackForKnownName: false,
    });
    const match = selectAthlete(answer);
    if (match.kind !== 'athlete') return selectWrapped(answer);
    const nameKey = normalizeName(match.name);
    const history = histories.get(nameKey) ?? match.rows;
    const { ids, truncated } = wrappedPeople(history);
    if (ids.length < 2 && request.selection === null) return selectWrapped(answer);
    const profiles = await mapLimited(ids, LIFTER_CARD_CONCURRENCY, async (id) =>
      [id, id === undefined ? null : await lifterById(ctx, id)] as const);
    const choices = wrappedChoices(newestSpelling(history) ?? match.name, request.labelYear, new Map(profiles));
    const selected = choices.find((choice) => choice.label === request.selection);
    if (!selected) return { kind: 'ambiguous', names: choices.map((choice) => choice.label), truncated };
    const rows = selected.id === undefined ? history.filter(unlinked) : history.filter((row) => row.lifter_id === selected.id);
    const score = exactSearchAnswer(rows, start, end);
    return score ? selectWrapped(score) : { kind: 'none', suggestions: [] };
  },
});
