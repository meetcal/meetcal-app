import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { MEMBER_REGISTRATIONS_MAX, MEMBERSHIPS_OF_LIFTER_MAX, NAMES_OF_LIFTER_MAX, readAll } from './boundedRead';
import { isShownByDefault } from './federations';
import { federationOfSiteId } from './sport80Sites';
import { countedHistory, type HistoryMatch, matchesHistory, soleLifter } from './lifterKeys';
import { markOf, readHistories, type Summary } from './history';
import { namesOfLifter } from './lifterCandidates';
import { INDEX_RANGES_ONE_QUERY_MAY_READ, type DocumentBudget } from './readBudget';
import { TIMELINE_READ_BATCH } from './meetReads';
import { hasNoMemberId, memberIdNamesLifter } from './memberIds';
import { MAX_NAME_LIST_LEN } from './requestLimits';
import { apiError, requireNameList, requireTextList } from './validation';
import { readShownHistories, type Histories } from './nameSearch';
import { distinctNameKeys, normalizeName } from './names';
import { newestSpelling } from './nameSpelling';
import { withPerformanceIds } from './performanceIds';
import { prMarks, type PrMarks } from './prs';
import { bestsSince, ZERO_BESTS, type ApiLiftingResult, type YearBests } from './results';
import { compareBytes } from './sort';
import { WCH_FEDERATION } from './wch';

export type LifterCard = {
  id: string;
  name: string;
  label: string;
  birth_year: number | null;
  gender: string | null;
  club: string | null;
  wso: string | null;
};

export type LifterChoice = LifterCard & { results: number; latest_date: string };

export type AthleteResults = {
  kind: 'results';
  lifter: LifterCard | null;
  province?: string;
  json: string;
  prs: PrMarks;
  year_bests: YearBests | null;
};

export type AthleteChoice = {
  kind: 'choose';
  name: string;
  lifters: LifterChoice[];
  other_results: number;
};

export type AthleteAnswer = AthleteResults | AthleteChoice;

const presentText = (value: string | undefined): string | null => (value === undefined || value.trim() === '' ? null : value);

type LabelFields = Pick<Doc<'lifters'>, 'birthYear' | 'wso' | 'club'>;

export function lifterLabel(lifter: LabelFields, year: number): string {
  const age = lifter.birthYear === undefined ? undefined : `Age ${year - lifter.birthYear}`;
  return [age, lifter.wso, lifter.club].map(presentText).filter((part): part is string => part !== null).join(' · ');
}

export function lifterCard(id: string, lifter: Doc<'lifters'> | null, rows: readonly ApiLiftingResult[], year: number): LifterCard {
  return {
    id,
    name: lifter?.name ?? newestSpelling(rows) ?? '',
    label: lifter ? lifterLabel(lifter, year) : '',
    birth_year: lifter?.birthYear ?? null,
    gender: presentText(lifter?.gender),
    club: presentText(lifter?.club),
    wso: presentText(lifter?.wso),
  };
}

export function newestFirst(rows: ApiLiftingResult[]): ApiLiftingResult[] {
  return rows.sort((a, b) => compareBytes(b.date, a.date));
}

export function athleteResults(lifter: LifterCard | null, rows: readonly ApiLiftingResult[], cutoff: string | undefined): AthleteResults {
  const province = !lifter && rows.every((row) => row.federation === WCH_FEDERATION) ? rows.find((row) => row.province)?.province : undefined;
  return {
    kind: 'results',
    lifter,
    ...(province ? { province } : {}),
    json: JSON.stringify(withPerformanceIds(rows)),
    prs: prMarks(rows),
    year_bests: cutoff === undefined ? null : (bestsSince(rows.map(markOf), cutoff) ?? ZERO_BESTS),
  };
}

export const hasResults = (answer: AthleteResults) => answer.json !== '[]';

export const unlinked = (row: ApiLiftingResult) => row.lifter_id === undefined;

export function rowsByLifter(history: readonly ApiLiftingResult[]): Map<string, ApiLiftingResult[]> {
  const byLifter = new Map<string, ApiLiftingResult[]>();
  for (const row of history) {
    if (row.lifter_id === undefined) continue;
    const rows = byLifter.get(row.lifter_id);
    if (rows) rows.push(row);
    else byLifter.set(row.lifter_id, [row]);
  }
  return byLifter;
}

export function choiceOf(card: LifterCard, rows: readonly ApiLiftingResult[]): LifterChoice {
  return { ...card, results: rows.length, latest_date: rows.reduce((latest, row) => (row.date > latest ? row.date : latest), '') };
}

export function choicesInOrder(choices: LifterChoice[]): LifterChoice[] {
  return choices.sort((a, b) => compareBytes(b.latest_date, a.latest_date) || b.results - a.results || compareBytes(a.id, b.id));
}

export async function lifterById(ctx: QueryCtx, athleteId: string): Promise<Doc<'lifters'> | null> {
  return await ctx.db
    .query('lifters')
    .withIndex('by_athleteId', (q) => q.eq('athleteId', athleteId))
    .unique();
}

export async function holderOfNumber(ctx: QueryCtx, memberId: string): Promise<{ athleteId: string; nameKeys: string[] } | null> {
  const membership = await ctx.db
    .query('lifter_memberships')
    .withIndex('by_membership', (q) => q.eq('membership', memberId))
    .first();
  return membership && { athleteId: membership.athleteId, nameKeys: await namesOfLifter(ctx, membership.athleteId) };
}

type EnteredMember = { memberId: string; name: string };
type NumberHolder = Awaited<ReturnType<typeof holderOfNumber>>;

function matchedHolder(entry: EnteredMember, holder: NumberHolder | undefined): string | null {
  return holder && memberIdNamesLifter(entry, holder.nameKeys) ? holder.athleteId : null;
}

export async function lifterOfEntry(ctx: QueryCtx, entry: EnteredMember): Promise<string | null> {
  return matchedHolder(entry, await holderOfNumber(ctx, entry.memberId));
}

const RANGES_PER_MEMBER = 2;
const RANGES_PER_SUMMARY = 2;
const MAX_HOLDER_DOCS = 1 + NAMES_OF_LIFTER_MAX;

export const membershipCapacity = (otherRanges: number): number =>
  Math.floor((INDEX_RANGES_ONE_QUERY_MAY_READ - otherRanges) / RANGES_PER_MEMBER);

type MemberRead = { otherRanges: number; documents: DocumentBudget; overflow: string };

async function readHolders(ctx: QueryCtx, ids: readonly string[], budget?: MemberRead) {
  const holders = new Map<string, NumberHolder>();
  if (budget && ids.length > membershipCapacity(budget.otherRanges)) throw apiError(413, budget.overflow);
  for (let start = 0; start < ids.length;) {
    const room = budget ? Math.max(1, Math.floor(budget.documents.left / MAX_HOLDER_DOCS)) : TIMELINE_READ_BATCH;
    const page = ids.slice(start, start + Math.min(room, TIMELINE_READ_BATCH));
    const read = await Promise.all(page.map(async (id) => [id, await holderOfNumber(ctx, id)] as const));
    for (const [id, holder] of read) {
      holders.set(id, holder);
      if (budget && holder) {
        budget.documents.left -= 1 + holder.nameKeys.length;
        if (budget.documents.left < 0) throw apiError(413, budget.overflow);
      }
    }
    start += page.length;
  }
  return holders;
}

async function entryHolders<Entry extends EnteredMember>(ctx: QueryCtx, entries: readonly Entry[], budget?: MemberRead) {
  const ids = [...new Set(entries.map((entry) => entry.memberId).filter((id) => id && !hasNoMemberId(id)))];
  const holders = await readHolders(ctx, ids, budget);
  const matched = new Map<Entry, NonNullable<NumberHolder>>();
  for (const entry of entries) {
    const holder = holders.get(entry.memberId);
    if (holder && matchedHolder(entry, holder)) matched.set(entry, holder);
  }
  return matched;
}

export async function liftersOfEntries<Entry extends EnteredMember>(ctx: QueryCtx, entries: readonly Entry[], budget?: MemberRead): Promise<Map<Entry, string>> {
  const holders = await entryHolders(ctx, entries, budget);
  return new Map([...holders].map(([entry, holder]) => [entry, holder.athleteId]));
}

function requireEntries(entries: readonly EnteredMember[]): void {
  requireTextList('memberships', entries.map(({ memberId }) => memberId), MAX_NAME_LIST_LEN);
  requireNameList(entries.map(({ name }) => name));
}

export async function requestedLifters(ctx: QueryCtx, histories: Histories, entries: readonly EnteredMember[], earlierRanges = 0) {
  requireEntries(entries);
  const candidates = entries.filter((entry) => histories.get(normalizeName(entry.name))?.length);
  const holders = await entryHolders(ctx, candidates);
  const matches = new Map<EnteredMember, HistoryMatch>();
  const unmatched = new Map<EnteredMember, NonNullable<NumberHolder>>();
  const missing = new Set<string>();
  for (const [entry, holder] of holders) {
    const { athleteId, nameKeys } = holder;
    if (!isShownByDefault(federationOfSiteId(athleteId))) continue;
    matches.set(entry, athleteId);
    const rows = histories.get(normalizeName(entry.name)) ?? [];
    if (rows.some((row) => matchesHistory(row, athleteId))) continue;
    if (rows.some((row) => matchesHistory(row, { unclaimedFor: athleteId }))) {
      unmatched.set(entry, holder);
      for (const key of nameKeys) if (!histories.has(key)) missing.add(key);
    }
  }
  const reads = earlierRanges + histories.size + RANGES_PER_MEMBER * candidates.length + missing.size + 2;
  if (reads > INDEX_RANGES_ONE_QUERY_MAY_READ) throw apiError(413, 'Too many alternate athlete names in one request');
  const aliases = missing.size ? await readHistories(ctx, [...missing]) : new Map<string, ApiLiftingResult[]>();
  for (const [entry, { athleteId, nameKeys }] of unmatched) {
    const linked = nameKeys.some((key) => (histories.get(key) ?? aliases.get(key))?.some((row) => matchesHistory(row, athleteId)));
    if (!linked) matches.set(entry, { unclaimedFor: athleteId });
  }
  return entries.map((entry) => matches.get(entry) ?? null);
}

export type EntrantHistory = { entry: EnteredMember; rows: ApiLiftingResult[] };

export async function entrantHistories(ctx: QueryCtx, summaries: ReadonlyMap<string, Summary>, entries: readonly EnteredMember[]): Promise<EntrantHistory[]> {
  requireEntries(entries);
  const summaryOf = (entry: EnteredMember) => summaries.get(normalizeName(entry.name));
  const withResults = entries.filter((entry) => summaryOf(entry)?.latest.length);
  const ofUnsharedNames = withResults.filter((entry) => !summaryOf(entry)?.sharedName);
  const lifters = await liftersOfEntries(ctx, ofUnsharedNames);
  const needingOwnRows = withResults.filter((entry) => {
    const summary = summaryOf(entry);
    const lifter = lifters.get(entry);
    return summary?.sharedName || (lifter !== undefined && lifter !== soleLifter(summary?.latest ?? []));
  });
  if (needingOwnRows.length === 0) return [];
  const histories = await readShownHistories(ctx, distinctNameKeys(needingOwnRows.map(({ name }) => name)), isShownByDefault);
  const earlierRanges = RANGES_PER_SUMMARY * summaries.size + RANGES_PER_MEMBER * ofUnsharedNames.length;
  const matches = await requestedLifters(ctx, histories, needingOwnRows, earlierRanges);
  return needingOwnRows.flatMap((entry, index): EntrantHistory[] => {
    const match = matches[index] ?? null;
    const isShared = summaryOf(entry)?.sharedName === true;
    if (match === null) return isShared ? [{ entry, rows: [] }] : [];
    const history = histories.get(normalizeName(entry.name)) ?? [];
    const rows = countedHistory(history, match);
    return isShared || rows.length < history.length ? [{ entry, rows }] : [];
  });
}

export async function membershipsOfLifter(ctx: QueryCtx, athleteId: string): Promise<string[]> {
  const entries = await readAll(
    ctx.db.query('lifter_memberships').withIndex('by_athleteId', (q) => q.eq('athleteId', athleteId)),
    MEMBERSHIPS_OF_LIFTER_MAX,
    'memberships of one lifter',
  );
  return entries.map((entry) => entry.membership);
}

export async function registrationsOfMember(ctx: QueryCtx, memberId: string): Promise<Doc<'athletes'>[]> {
  return await readAll(
    ctx.db.query('athletes').withIndex('by_memberId', (q) => q.eq('memberId', memberId)),
    MEMBER_REGISTRATIONS_MAX,
    'registrations of one member',
  );
}

export async function rowsOfLifter(ctx: QueryCtx, athleteId: string, nameKeys: readonly string[]): Promise<ApiLiftingResult[]> {
  const keys = [...new Set([...nameKeys, ...(await namesOfLifter(ctx, athleteId))])];
  const histories = await readHistories(ctx, keys);
  return newestFirst([...histories.values()].flat().filter((row) => row.lifter_id === athleteId));
}
