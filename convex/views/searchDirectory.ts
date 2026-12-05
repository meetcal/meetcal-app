import { isListOf, isNumber, isPairOf, isString, parsedAs } from '../lib/json';
import { chunks } from '../lib/concurrency';
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { normalizeName } from '../lib/names';
import { compareCollated } from '../lib/sort';
import { RESULT_NAMES_VIEW, SEARCH_SHARD_PREFIX, SEARCH_SHARD_SIZES_VIEW, LEGACY_SEARCH_SHARD_SIZES_VIEWS, searchShardKey } from '../lib/viewKeys';
import { deleteView, deleteViewsWithPrefix, jsonChunks, readViewJsonAnyAge, readViewTextAnyAge, textChunks, writeView } from '../lib/views';
import { directoryNames, directoryText, nameBigrams, shardDirectory } from '../lib/directory';

const STALE_SHARD_DELETE_BATCH = 200;

const SHARD_PATCH_BATCH = 20;

export const storeResultNames = internalMutation({
  args: { chunks: v.array(v.string()) },
  handler: async (ctx, { chunks }) => {
    await writeView(ctx, RESULT_NAMES_VIEW, chunks, [], { text: true });
  },
});

export const syncResultNames = internalMutation({
  args: { names: v.array(v.string()) },
  handler: async (ctx, { names }) => {
    const directory = new Set(directoryNames((await readViewTextAnyAge(ctx, RESULT_NAMES_VIEW)) ?? ''));
    const added: string[] = [];
    const removed: string[] = [];
    for (const name of new Set(names)) {
      const hasResult =
        (await ctx.db
          .query('lifting_results')
          .withIndex('by_nameKey_and_date', (q) => q.eq('nameKey', normalizeName(name)))
          // oxlint-disable-next-line convex/no-filter-in-query -- the index holds the folded name; this keeps the exact spelling within that one key's range
          .filter((q) => q.eq(q.field('name'), name))
          .first()) !== null;
      if (hasResult && !directory.has(name)) {
        directory.add(name);
        added.push(name);
      } else if (!hasResult && directory.delete(name)) {
        removed.push(name);
      }
    }
    if (added.length + removed.length === 0) return { added, removed };
    await writeView(ctx, RESULT_NAMES_VIEW, textChunks(directoryText([...directory].sort(compareCollated))), [], { text: true });
    for (const [names, present] of [
      [added, true],
      [removed, false],
    ] as const) {
      for (const name of names) {
        const pending = await ctx.db
          .query('search_shard_pending')
          .withIndex('by_name', (q) => q.eq('name', name))
          .unique();
        if (pending) await ctx.db.patch(pending._id, { present });
        else await ctx.db.insert('search_shard_pending', { name, present });
      }
    }
    return { added, removed };
  },
});

export const storeSearchShards = internalMutation({
  args: { shards: v.array(v.object({ bigram: v.string(), text: v.string() })) },
  handler: async (ctx, { shards }) => {
    for (const { bigram, text } of shards) await writeView(ctx, searchShardKey(bigram), textChunks(text), [], { text: true });
  },
});

export const storeSearchShardSizes = internalMutation({
  args: { sizes: v.array(v.object({ bigram: v.string(), count: v.number() })) },
  handler: async (ctx, { sizes }) => {
    await writeView(ctx, SEARCH_SHARD_SIZES_VIEW, jsonChunks(sizes.map(({ bigram, count }) => [bigram, count])), []);
    for (const key of LEGACY_SEARCH_SHARD_SIZES_VIEWS) await deleteView(ctx, key);
  },
});

export const deleteSearchShards = internalMutation({
  args: { keys: v.array(v.string()) },
  handler: async (ctx, { keys }) => {
    for (const key of keys) {
      if (key.startsWith(SEARCH_SHARD_PREFIX)) await deleteViewsWithPrefix(ctx, key);
    }
  },
});

export const patchSearchShards = internalMutation({
  args: { bigrams: v.array(v.string()), added: v.array(v.string()), removed: v.array(v.string()) },
  handler: async (ctx, { bigrams, added, removed }) => {
    const sizes: { bigram: string; count: number }[] = [];
    for (const bigram of bigrams) {
      const key = searchShardKey(bigram);
      const names = new Set(directoryNames((await readViewTextAnyAge(ctx, key)) ?? ''));
      const before = names.size;
      let changed = false;
      for (const name of added) {
        if (nameBigrams(name).has(bigram) && !names.has(name)) {
          names.add(name);
          changed = true;
        }
      }
      for (const name of removed) {
        if (nameBigrams(name).has(bigram) && names.delete(name)) changed = true;
      }
      if (changed || before === 0) {
        if (names.size === 0) await deleteViewsWithPrefix(ctx, key);
        else await writeView(ctx, key, textChunks(directoryText([...names].sort(compareCollated))), [], { text: true });
      }
      sizes.push({ bigram, count: names.size });
    }
    await mergeShardSizes(ctx, sizes);
    return sizes;
  },
});

async function mergeShardSizes(ctx: MutationCtx, sizes: readonly { bigram: string; count: number }[]): Promise<void> {
  const stored = await readViewJsonAnyAge(ctx, SEARCH_SHARD_SIZES_VIEW);
  if (stored === null) return;
  const table = new Map<string, number>(parsedAs(stored, isListOf(isPairOf(isString, isNumber)), 'the search shard sizes'));
  let changed = false;
  for (const { bigram, count } of sizes) {
    if (count > 0 && table.get(bigram) !== count) {
      table.set(bigram, count);
      changed = true;
    } else if (count === 0 && table.delete(bigram)) {
      changed = true;
    }
  }
  if (changed) await writeView(ctx, SEARCH_SHARD_SIZES_VIEW, jsonChunks([...table]), []);
}

const SHARD_BATCH_CHARS = 1_500_000;

export async function rebuildSearchShards(ctx: ActionCtx, sortedNames: readonly string[]): Promise<void> {
  const shards = shardDirectory(sortedNames);
  let batch: { bigram: string; text: string }[] = [];
  let batchChars = 0;
  for (const [bigram, names] of shards) {
    const text = directoryText(names);
    if (batch.length > 0 && batchChars + text.length > SHARD_BATCH_CHARS) {
      await ctx.runMutation(internal.views.storeSearchShards, { shards: batch });
      batch = [];
      batchChars = 0;
    }
    batch.push({ bigram, text });
    batchChars += text.length;
  }
  if (batch.length > 0) await ctx.runMutation(internal.views.storeSearchShards, { shards: batch });
  await ctx.runMutation(internal.views.storeSearchShardSizes, {
    sizes: [...shards].map(([bigram, names]) => ({ bigram, count: names.length })),
  });
  const current = new Set([...shards.keys()].map(searchShardKey));
  const stale = (await ctx.runQuery(internal.views.viewKeysWithPrefix, { prefix: SEARCH_SHARD_PREFIX })).filter((key: string) => !current.has(key));
  for (const keys of chunks(stale, STALE_SHARD_DELETE_BATCH)) await ctx.runMutation(internal.views.deleteSearchShards, { keys });
}

export const buildSearchShards = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => {
    const text: string | null = await ctx.runQuery(internal.views.textViewAnyAge, { key: RESULT_NAMES_VIEW });
    const names = directoryNames(text ?? '');
    await rebuildSearchShards(ctx, names);
    return names.length;
  },
});

export const pendingShardChanges = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query('search_shard_pending').take(500);
    if (rows.length === 0) return [];
    const directory = new Set(directoryNames((await readViewTextAnyAge(ctx, RESULT_NAMES_VIEW)) ?? ''));
    return rows.map(({ _id, name }) => ({ id: _id, name, present: directory.has(name) }));
  },
});

export const clearPendingShardChanges = internalMutation({
  args: { applied: v.array(v.object({ id: v.id('search_shard_pending'), present: v.boolean() })) },
  handler: async (ctx, { applied }) => {
    const directory = new Set(directoryNames((await readViewTextAnyAge(ctx, RESULT_NAMES_VIEW)) ?? ''));
    for (const { id, present } of applied) {
      const row = await ctx.db.get(id);
      if (row && directory.has(row.name) === present) await ctx.db.delete(id);
    }
  },
});

export async function applyPendingShardChanges(ctx: ActionCtx): Promise<void> {
  for (;;) {
    const pending: { id: Id<'search_shard_pending'>; name: string; present: boolean }[] = await ctx.runQuery(internal.views.pendingShardChanges, {});
    if (pending.length === 0) return;
    const added = pending.filter((p) => p.present).map((p) => p.name);
    const removed = pending.filter((p) => !p.present).map((p) => p.name);
    const bigrams = new Set<string>();
    for (const { name } of pending) for (const bigram of nameBigrams(name)) bigrams.add(bigram);
    const list = [...bigrams];
    for (const batch of chunks(list, SHARD_PATCH_BATCH)) {
      await ctx.runMutation(internal.views.patchSearchShards, { bigrams: batch, added, removed });
    }
    await ctx.runMutation(internal.views.clearPendingShardChanges, { applied: pending.map(({ id, present }) => ({ id, present })) });
    if (pending.length < 500) return;
  }
}
