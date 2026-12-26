import { v } from 'convex/values';
import { internalQuery } from './_generated/server';
import { isShownByDefault } from './lib/federations';
import type { GroupPage } from './lib/groupReads';
import { type Registration, withTotalPrs } from './lib/groupStats';
import { toCompactRow } from './lib/leaderboard';
import { liftersOfEntries, membershipCapacity } from './lib/lifterHistory';
import { countedLifterOf } from './lib/lifterKeys';
import { DOCUMENTS_ONE_QUERY_MAY_READ } from './lib/readBudget';
import { NAMES_OF_LIFTER_MAX } from './lib/boundedRead';
import { meetResultTitles } from './lib/meetReads';
import { readShownHistories } from './lib/nameSearch';
import { clubSpellings } from './reference';

const REGISTRATION_RANGES = 1;
export const GROUP_REGISTRATION_PAGE_SIZE = membershipCapacity(REGISTRATION_RANGES);

export const spellings = internalQuery({
  args: { club: v.string() },
  handler: async (ctx, { club }): Promise<string[]> => await clubSpellings(ctx, club),
});

export const registrations = internalQuery({
  args: { kind: v.union(v.literal('club'), v.literal('wso')), name: v.string(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { kind, name, cursor }): Promise<GroupPage> => {
    const entered = kind === 'club'
      ? ctx.db.query('athletes').withIndex('by_club', (q) => q.eq('club', name))
      : ctx.db.query('athletes').withIndex('by_wso', (q) => q.eq('wso', name));
    const { page, isDone, continueCursor } = await entered.paginate({ cursor, numItems: GROUP_REGISTRATION_PAGE_SIZE });
    const lifters = await liftersOfEntries(ctx, page, {
      otherRanges: REGISTRATION_RANGES,
      documents: { left: DOCUMENTS_ONE_QUERY_MAY_READ - page.length - NAMES_OF_LIFTER_MAX - 2 },
      overflow: 'too many membership names on one page of registrations',
    });
    const entries = page.map((row): Registration => [row.name, row.meet, lifters.get(row) ?? null]);
    return { json: JSON.stringify(entries), isDone, continueCursor };
  },
});

export const resultTitles = internalQuery({
  args: { meets: v.array(v.string()) },
  handler: async (ctx, { meets }): Promise<string> =>
    JSON.stringify(await Promise.all(meets.map(async (meet) => [meet, await meetResultTitles(ctx, meet)]))),
});

export const histories = internalQuery({
  args: { names: v.array(v.string()), from: v.string(), to: v.string() },
  handler: async (ctx, { names, from, to }): Promise<string> => {
    const read = await readShownHistories(ctx, names, isShownByDefault);
    return JSON.stringify(
      [...read.values()].flatMap((history) => {
        const shared = new Set(history.map(countedLifterOf)).size > 1;
        return withTotalPrs(history)
          .reverse()
          .filter(({ row }) => row.date >= from && row.date <= to)
          .map(({ row, totalPr }) => [toCompactRow(row), totalPr, shared]);
      }),
    );
  },
});
