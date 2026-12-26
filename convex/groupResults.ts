import { v } from 'convex/values';
import { internalQuery } from './_generated/server';
import { isShownByDefault } from './lib/federations';
import { GROUP_TITLE_BATCH, type GroupPage } from './lib/groupReads';
import { hasUnlinkedResultsFor, type Registration, withTotalPrs } from './lib/groupStats';
import { toCompactRow } from './lib/leaderboard';
import { liftersOfEntries, membershipCapacity } from './lib/lifterHistory';
import { hasNamesakes } from './lib/lifterKeys';
import { DOCUMENTS_ONE_QUERY_MAY_READ } from './lib/readBudget';
import { NAMES_OF_LIFTER_MAX } from './lib/boundedRead';
import { normalizeName } from './lib/names';
import { groupBy } from './lib/groupBy';
import { rosterEntryFor } from './lib/medals';
import { MAX_MEET_PARTICIPATION_DOCUMENTS, meetResultTitles, rosterDocs } from './lib/meetReads';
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
  handler: async (ctx, { meets }): Promise<string> => {
    if (meets.length > GROUP_TITLE_BATCH) throw new Error('Too many group rosters in one read');
    const read: [string, [string[], string[]]][] = [];
    let left = DOCUMENTS_ONE_QUERY_MAY_READ;
    for (const meet of meets) {
      if (left < MAX_MEET_PARTICIPATION_DOCUMENTS) break;
      const [titles, roster] = await Promise.all([meetResultTitles(ctx, meet), rosterDocs(ctx, meet)]);
      left -= titles.length + roster.length + 2;
      const byName = groupBy(roster, (entry) => normalizeName(entry.name));
      const ambiguous = [...byName].flatMap(([key, entries]) => rosterEntryFor(entries) ? [] : [key]);
      read.push([meet, [titles, ambiguous]]);
    }
    return JSON.stringify(read);
  },
});

export const histories = internalQuery({
  args: { entrants: v.array(v.object({ nameKey: v.string(), entrant: v.union(v.string(), v.null()) })), from: v.string(), to: v.string() },
  handler: async (ctx, { entrants, from, to }): Promise<string> => {
    const read = await readShownHistories(ctx, entrants.map(({ nameKey }) => nameKey), isShownByDefault);
    const answer: [unknown, boolean, boolean, boolean][] = [];
    for (const { nameKey, entrant } of entrants) {
      const history = read.get(nameKey) ?? [];
      const shared = hasNamesakes(history);
      const facts = entrant !== null && hasUnlinkedResultsFor(history, entrant)
        ? await ctx.db.query('lifters').withIndex('by_athleteId', (q) => q.eq('athleteId', entrant)).first()
        : null;
      for (const { row, totalPr, unlinked } of withTotalPrs(history, facts).reverse()) {
        if (row.date >= from && row.date <= to) answer.push([toCompactRow(row), totalPr, shared, unlinked]);
      }
    }
    return JSON.stringify(answer);
  },
});
