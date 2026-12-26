import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { MEMBER_REGISTRATIONS_MAX, MEMBERSHIPS_OF_LIFTER_MAX, readAll } from './boundedRead';
import { markOf, readHistories } from './history';
import { namesOfLifter } from './lifterCandidates';
import { memberIdNamesLifter } from './memberIds';
import { newestSpelling } from './names';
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
    json: JSON.stringify(rows),
    prs: prMarks(rows),
    year_bests: cutoff === undefined ? null : (bestsSince(rows.filter((row) => !row.identity_conflict).map(markOf), cutoff) ?? ZERO_BESTS),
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

export async function lifterOfEntry(ctx: QueryCtx, entry: { memberId: string; name: string }): Promise<string | null> {
  const holder = await holderOfNumber(ctx, entry.memberId);
  return holder !== null && memberIdNamesLifter(entry, holder.nameKeys) ? holder.athleteId : null;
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
