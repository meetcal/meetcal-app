import { api, internal } from '../_generated/api';
import type { ActionCtx } from '../_generated/server';
import { chunks, mapLimited } from './concurrency';
import { type Group, groupLabel } from './group';
import { GroupMembers, type GroupResult, meetsOf, type Registration } from './groupStats';
import { isAnything, isBoolean, isListOf, isPairOf, isString, isStringList, isTextPair, parsedAs } from './json';
import { fromCompactRow, readCompactRow } from './leaderboard';
import { normalizeName } from './names';
import type { EditionMedals } from './placings';
import { apiError } from './validation';

export const GROUP_MAX_REGISTRATION_PAGES = 100;
export const GROUP_TITLE_BATCH = 200;
export const GROUP_HISTORY_BATCH = 50;
export const GROUP_MEDAL_MEMBERS = 2000;
export const GROUP_READ_CONCURRENCY = 8;

export const ALL_TIME = { from: '', to: '\uffff' } as const;

export type GroupPage = { json: string; isDone: boolean; continueCursor: string };

type Reader = Pick<ActionCtx, 'runQuery'>;

async function registrationsUnder(ctx: Reader, group: Group): Promise<Registration[]> {
  const entered: Registration[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < GROUP_MAX_REGISTRATION_PAGES; pages++) {
    const page: GroupPage = await ctx.runQuery(internal.groupResults.registrations, { ...group, cursor });
    entered.push(...parsedAs(page.json, isListOf(isTextPair), 'a page of registrations'));
    if (page.isDone) return entered;
    cursor = page.continueCursor;
  }
  throw apiError(500, `the registrations of ${groupLabel(group)} did not finish within ${GROUP_MAX_REGISTRATION_PAGES} pages`);
}

async function registrationsOf(ctx: Reader, group: Group): Promise<Registration[]> {
  const names: string[] = group.kind === 'club' ? await ctx.runQuery(internal.groupResults.spellings, { club: group.name }) : [group.name];
  const entered = await mapLimited(names, GROUP_READ_CONCURRENCY, async (name) => await registrationsUnder(ctx, { kind: group.kind, name }));
  return entered.flat();
}

async function titlesOf(ctx: Reader, meets: readonly string[]): Promise<Map<string, string[]>> {
  const read = await mapLimited(chunks(meets, GROUP_TITLE_BATCH), GROUP_READ_CONCURRENCY, async (batch) =>
    parsedAs(await ctx.runQuery(internal.groupResults.resultTitles, { meets: batch }), isListOf(isPairOf(isString, isStringList)), 'a batch of results titles'),
  );
  return new Map(read.flat());
}

const isMarkedRow = isPairOf(isAnything, isBoolean);

export async function readGroup(ctx: Reader, group: Group, { from, to }: { from: string; to: string }): Promise<{ members: GroupMembers; results: GroupResult[] }> {
  const registrations = await registrationsOf(ctx, group);
  if (registrations.length === 0) throw apiError(404, `No registrations found for ${groupLabel(group)}`);
  const members = new GroupMembers(registrations, await titlesOf(ctx, [...new Set(registrations.map(([, meet]) => meet))]));
  const names = [...new Set(registrations.map(([name]) => normalizeName(name)))];
  const read = await mapLimited(chunks(names, GROUP_HISTORY_BATCH), GROUP_READ_CONCURRENCY, async (batch) =>
    parsedAs(await ctx.runQuery(internal.groupResults.histories, { names: batch, from, to }), isListOf(isMarkedRow), 'a batch of histories')
      .map(([row, totalPr]): GroupResult => ({ row: fromCompactRow(readCompactRow(row)), totalPr }))
      .filter(({ row }) => members.entered(row)),
  );
  return { members, results: read.flat() };
}

export async function readGroupMedals(ctx: Reader, members: GroupMembers, results: readonly GroupResult[], pass: string | undefined): Promise<{ years: string[]; medals: EditionMedals[] }[]> {
  const reads = meetsOf(results).flatMap(({ titles, years }) =>
    chunks(members.namesAt(titles), GROUP_MEDAL_MEMBERS).map((names) => ({ years, args: { meets: titles, members: names, pass } })),
  );
  return await mapLimited(reads, GROUP_READ_CONCURRENCY, async ({ years, args }) => ({ years, medals: await ctx.runQuery(api.results.groupMedals, args) }));
}
