import * as Effect from 'effect/Effect';
import { isStringList, parsedAs } from '../lib/json';
import { v } from 'convex/values';
import { internalMutation, internalQuery, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { attempting, computing, type AttemptFailed } from '../lib/effects';
import { meetPageBudget, nextMeetRow } from '../lib/meetData';
import { compareBytes } from '../lib/sort';
import { MEET_INDEX_VIEW, meetViewsPrefix } from '../lib/viewKeys';
import { deleteViewsWithPrefix, jsonChunks, readViewJsonAnyAge, writeView, viewKeysWithPrefix as keysWithPrefix } from '../lib/views';

const DISTINCT_MEETS_PER_PAGE = 500;

export const distinctMeetsPage = internalQuery({
  args: { table: v.union(v.literal('lifting_results'), v.literal('athletes')), after: v.union(v.string(), v.null()) },
  handler: async (ctx, { table, after }): Promise<{ meets: string[]; after: string | null }> => {
    const meets: string[] = [];
    const budget = meetPageBudget();
    let last = after;
    for (let i = 0; i < DISTINCT_MEETS_PER_PAGE; i += 1) {
      const step = await nextMeetRow(ctx, table, { after: last }, budget);
      if (step.kind === 'end') return { meets, after: null };
      if (step.kind === 'paused') return { meets, after: step.after };
      meets.push(step.row.meet);
      last = step.row.meet;
    }
    return { meets, after: last };
  },
});

const MEET_ROWS_PER_PAGE = 2000;

export const meetRowNamesPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }): Promise<{ names: string[]; cursor: string | null }> => {
    const page = await ctx.db.query('meets').paginate({ cursor, numItems: MEET_ROWS_PER_PAGE });
    return { names: page.page.map((meet) => meet.name), cursor: page.isDone ? null : page.continueCursor };
  },
});

type MeetRowNames = { names: string[]; cursor: string | null };
type DistinctMeets = { meets: string[]; after: string | null };

export const discoverMeets = Effect.fnUntraced(function* (ctx: ActionCtx): Effect.fn.Return<string[], AttemptFailed> {
  const names = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: MeetRowNames = yield* attempting((): Promise<MeetRowNames> => ctx.runQuery(internal.views.meetRowNamesPage, { cursor }));
    for (const name of page.names) names.add(name);
    cursor = page.cursor;
  } while (cursor !== null);
  let after: string | null = null;
  do {
    const page: DistinctMeets = yield* attempting((): Promise<DistinctMeets> => ctx.runQuery(internal.views.distinctMeetsPage, { table: 'athletes', after }));
    for (const meet of page.meets) names.add(meet);
    after = page.after;
  } while (after !== null);
  return [...names].sort(compareBytes);
});

export const storeMeetIndex = internalMutation({
  args: { chunks: v.array(v.string()) },
  handler: async (ctx, { chunks }) => {
    await writeView(ctx, MEET_INDEX_VIEW, chunks, []);
  },
});

export const patchMeetIndex = internalMutation({
  args: { add: v.array(v.string()), remove: v.array(v.string()) },
  handler: async (ctx, { add, remove }) => {
    const text = await readViewJsonAnyAge(ctx, MEET_INDEX_VIEW);
    if (text === null) return;
    const meets = new Set(parsedAs(text, isStringList, 'the meet index'));
    for (const meet of add) meets.add(meet);
    for (const meet of remove) meets.delete(meet);
    await writeView(ctx, MEET_INDEX_VIEW, jsonChunks([...meets].sort(compareBytes)), []);
  },
});

export const loadMeetIndex = Effect.fnUntraced(function* (ctx: ActionCtx): Effect.fn.Return<string[], AttemptFailed> {
  const text = yield* attempting((): Promise<string | null> => ctx.runQuery(internal.views.jsonViewAnyAge, { key: MEET_INDEX_VIEW }));
  if (text !== null) return yield* computing(() => parsedAs(text, isStringList, 'the meet index'));
  const meets = yield* discoverMeets(ctx);
  yield* attempting(() => ctx.runMutation(internal.views.storeMeetIndex, { chunks: jsonChunks(meets) }));
  return meets;
});

export const meetsWithViews = internalQuery({
  args: { meets: v.array(v.string()) },
  handler: async (ctx, { meets }) => {
    const found = await Promise.all(
      meets.map(async (meet) => {
        const row = await ctx.db
          .query('meets')
          .withIndex('by_name', (q) => q.eq('name', meet))
          .first();
        if (row) return meet;
        const athlete = await ctx.db
          .query('athletes')
          .withIndex('by_meet', (q) => q.eq('meet', meet))
          .first();
        return athlete ? meet : null;
      }),
    );
    return found.filter((meet): meet is string => meet !== null);
  },
});

export const deleteMeetViews = internalMutation({
  args: { meets: v.array(v.string()) },
  handler: async (ctx, { meets }) => {
    let deleted = 0;
    for (const meet of meets) deleted += await deleteViewsWithPrefix(ctx, meetViewsPrefix(meet));
    return deleted;
  },
});

export const viewKeysWithPrefix = internalQuery({
  args: { prefix: v.string() },
  handler: async (ctx, { prefix }) => await keysWithPrefix(ctx, prefix),
});
