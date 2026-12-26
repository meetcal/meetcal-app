import { api, internal } from '../_generated/api';
import type { ActionCtx } from '../_generated/server';
import { chunks, mapLimited } from './concurrency';
import { type Group, groupLabel } from './group';
import { entrantsOf, GroupMembers, type GroupResult, meetsOf, type Registration } from './groupStats';
import { isBoolean, isListOf, isPairOf, isString, isStringList, isStringOrNull, parsedAs } from './json';
import { fromCompactRow, readCompactRow } from './leaderboard';
import type { EditionMedals } from './placings';
import { apiError } from './validation';

export const GROUP_MAX_REGISTRATION_PAGES = 100;
export const GROUP_TITLE_BATCH = 50;
export const GROUP_HISTORY_BATCH = 50;
export const GROUP_MEDAL_MEMBERS = 2000;
export const GROUP_READ_CONCURRENCY = 8;

export const ALL_TIME = { from: '', to: '\uffff' } as const;

export type GroupPage = { json: string; isDone: boolean; continueCursor: string };

type Reader = Pick<ActionCtx, 'runQuery'>;

const isRegistration = (row: unknown): row is Registration =>
  Array.isArray(row) && row.length === 3 && isString(row[0]) && isString(row[1]) && isStringOrNull(row[2]);

async function registrationsUnder(ctx: Reader, group: Group): Promise<Registration[]> {
  const entered: Registration[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < GROUP_MAX_REGISTRATION_PAGES; pages++) {
    const page: GroupPage = await ctx.runQuery(internal.groupResults.registrations, { ...group, cursor });
    entered.push(...parsedAs(page.json, isListOf(isRegistration), 'a page of registrations'));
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

const isTitleList = isListOf(isPairOf(isString, isPairOf(isStringList, isStringList)));

async function titlesOfBatch(ctx: Reader, kind: Group['kind'], meets: readonly string[]) {
  const read: [string, [string[], string[]]][] = [];
  while (read.length < meets.length) {
    const page = parsedAs(await ctx.runQuery(internal.groupResults.resultTitles, { kind, meets: meets.slice(read.length) }), isTitleList, 'a batch of results titles');
    if (page.length === 0) throw new Error('a batch of results titles did not advance');
    read.push(...page);
  }
  return read;
}

async function titlesOf(ctx: Reader, kind: Group['kind'], meets: readonly string[]) {
  const read = await mapLimited(chunks(meets, GROUP_TITLE_BATCH), GROUP_READ_CONCURRENCY, async (batch) => await titlesOfBatch(ctx, kind, batch));
  return new Map(read.flat());
}

const isMarkedRow = (item: unknown): item is [unknown, boolean, boolean, boolean, boolean] =>
  Array.isArray(item) && item.length === 5 && item.slice(1).every(isBoolean);

export async function readGroup(ctx: Reader, group: Group, { from, to }: { from: string; to: string }): Promise<GroupResult[]> {
  const registrations = await registrationsOf(ctx, group);
  if (registrations.length === 0) throw apiError(404, `No registrations found for ${groupLabel(group)}`);
  const members = new GroupMembers(registrations, await titlesOf(ctx, group.kind, [...new Set(registrations.map(([, meet]) => meet))]));
  const read = await mapLimited(chunks(entrantsOf(registrations), GROUP_HISTORY_BATCH), GROUP_READ_CONCURRENCY, async (batch) =>
    parsedAs(await ctx.runQuery(internal.groupResults.histories, { entrants: batch, from, to }), isListOf(isMarkedRow), 'a batch of histories')
      .flatMap(([compact, totalPr, shared, unlinked, ofUnknownPerson]): GroupResult[] => {
        const row = fromCompactRow(readCompactRow(compact));
        return members.entered(row, { shared, unlinked, ofUnknownPerson }) ? [{ row, totalPr, unlinked }] : [];
      }),
  );
  return read.flat();
}

export async function readGroupMedals(
  ctx: Reader, results: readonly GroupResult[], pass: string | undefined, dates: { from?: string; to?: string },
): Promise<{ years: string[]; medals: EditionMedals[] }[]> {
  const reads = meetsOf(results).flatMap(({ titles, years, members }) =>
    chunks(members, GROUP_MEDAL_MEMBERS).map((batch) => ({ years, args: { meets: titles, members: batch, pass, ...dates } })),
  );
  return await mapLimited(reads, GROUP_READ_CONCURRENCY, async ({ years, args }) => ({ years, medals: await ctx.runQuery(api.results.groupMedals, args) }));
}
