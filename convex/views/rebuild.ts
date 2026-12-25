import { isStringList, isTextPair, parsedAs, itemAt, last } from '../lib/json';
import { chunks } from '../lib/concurrency';
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery, type ActionCtx, type QueryCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { HISTORY_READY, writeHistories } from '../lib/history';
import { normalizeName } from '../lib/names';
import { compareBytes, compareCollated } from '../lib/sort';
import { INTERNAL_VIEW_PREFIXES, natKey, RESULT_NAMES_VIEW, viewDependencies } from '../lib/viewKeys';
import { deleteHeaderAndChunks, jsonChunks, readViewJsonAnyAge, readViewTextAnyAge, textChunks, writeView } from '../lib/views';
import { directoryNames, directoryText } from '../lib/directory';
import { buildStats } from './builders';
import { discoverMeets, loadMeetIndex } from './meetIndex';
import { deleteHandled, refreshState, scheduleRefresh } from './refresh';
import { rebuildSearchShards } from './searchDirectory';
import { HINT_DELETE_BATCH, REBUILD_STAGES, REBUILD_STALE_MS, REBUILD_WAIT_MS, REFRESH_BUSY_RETRY_MS, type RebuildPosition, type RebuildStage, type RefreshBegin, STAGE_BUDGET_MS } from './shared';

const PAGE_SIZE = 8000;

export const scanResultsPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query('lifting_results').paginate({ cursor, numItems: PAGE_SIZE });
    const names = new Set<string>();
    const classes = new Set<string>();
    for (const row of page.page) {
      names.add(row.name);
      if (row.federation !== undefined && row.age !== undefined) classes.add(JSON.stringify([row.federation, row.age]));
    }
    return { names: [...names], classes: [...classes], cursor: page.continueCursor, isDone: page.isDone };
  },
});

export const buildHistories = internalMutation({
  args: { keys: v.array(v.string()) },
  handler: async (ctx, { keys }) => await writeHistories(ctx, keys),
});

const PRUNE_PAGE = 4000;

export const summaryKeysAfter = internalQuery({
  args: { after: v.string(), limit: v.number() },
  handler: async (ctx, { after, limit }) =>
    (
      await ctx.db
        .query('athlete_summary')
        .withIndex('by_nameKey', (q) => q.gt('nameKey', after))
        .take(limit)
    ).map((row) => row.nameKey),
});

export const markHistoriesReady = internalMutation({
  args: {},
  handler: async (ctx) => {
    const row = await ctx.db
      .query('data_versions')
      .withIndex('by_table', (q) => q.eq('table', HISTORY_READY))
      .unique();
    if (row) await ctx.db.patch(row._id, { version: 1 });
    else await ctx.db.insert('data_versions', { table: HISTORY_READY, version: 1 });
  },
});

const HISTORY_BATCH = 250;

export async function rebuildMeet(ctx: ActionCtx, meet: string): Promise<void> {
  await ctx.runMutation(internal.views.buildMeet, { meet });
  await ctx.runMutation(internal.views.buildMeetTimelines, { meet });
  await buildStats(ctx, meet);
}

const REBUILD_CLASSES_VIEW = 'rebuild|classes';

const SCAN_NAMES_VIEW = 'rebuild|scan-names';

const SCAN_CLASSES_VIEW = 'rebuild|scan-classes';

const sourceVersion = v.object({ table: v.string(), version: v.number() });

const rebuildStageArgs = {
  stage: v.union(...REBUILD_STAGES.map((stage) => v.literal(stage))),
  offset: v.number(),
  after: v.optional(v.string()),
  cursor: v.optional(v.string()),
  hints: v.optional(v.array(v.object({ id: v.string(), seq: v.number() }))),
  versions: v.optional(v.array(sourceVersion)),
  again: v.boolean(),
  startedAt: v.optional(v.number()),
};

export const deleteHintsUpdatedBefore = internalMutation({
  args: { before: v.number() },
  handler: async (ctx, { before }) => {
    const stale = await ctx.db
      .query('view_hints')
      .withIndex('by_updatedAt', (q) => q.gte('updatedAt', 0).lt('updatedAt', before))
      .take(HINT_DELETE_BATCH);
    for (const hint of stale) await ctx.db.delete(hint._id);
    return stale.length;
  },
});

const SWEEP_PAGE = 200;

const SWEEP_CHUNK_BUDGET = 8;

async function changedSince(ctx: QueryCtx, key: string, since: number): Promise<boolean> {
  for (const { kind, key: hintKey } of viewDependencies(key)?.hints ?? []) {
    const hint = await ctx.db
      .query('view_hints')
      .withIndex('by_kind_key', (q) => q.eq('kind', kind).eq('key', hintKey))
      .first();
    if (hint && (hint.updatedAt ?? 0) >= since) return true;
  }
  return false;
}

export const sweepViewsPage = internalMutation({
  args: { after: v.string(), before: v.number() },
  handler: async (ctx, { after, before }) => {
    const headers = await ctx.db
      .query('views')
      .withIndex('by_key', (q) => q.gt('key', after))
      .take(SWEEP_PAGE);
    let deleted = 0;
    let chunks = 0;
    for (const [i, header] of headers.entries()) {
      if (deleted > 0 && chunks + header.chunk_count > SWEEP_CHUNK_BUDGET) return { after: itemAt(headers, i - 1).key, deleted };
      if (header.built_at >= before || INTERNAL_VIEW_PREFIXES.some((prefix) => header.key.startsWith(prefix))) continue;
      if (await changedSince(ctx, header.key, before)) continue;
      await deleteHeaderAndChunks(ctx, header);
      deleted += 1;
      chunks += header.chunk_count;
    }
    return { after: headers.length < SWEEP_PAGE ? null : last(headers).key, deleted };
  },
});

export const storeScratchText = internalMutation({
  args: { key: v.string(), chunks: v.array(v.string()) },
  handler: async (ctx, { key, chunks }) => {
    await writeView(ctx, key, chunks, [], { text: true });
  },
});

export const storeScratchJson = internalMutation({
  args: { key: v.string(), chunks: v.array(v.string()) },
  handler: async (ctx, { key, chunks }) => {
    await writeView(ctx, key, chunks, []);
  },
});

export const jsonViewAnyAge = internalQuery({
  args: { key: v.string() },
  handler: async (ctx, { key }) => await readViewJsonAnyAge(ctx, key),
});

export const textViewAnyAge = internalQuery({
  args: { key: v.string() },
  handler: async (ctx, { key }) => await readViewTextAnyAge(ctx, key),
});

export const queueRefresh = internalMutation({
  args: { delayMs: v.number() },
  handler: async (ctx, { delayMs }) => {
    await scheduleRefresh(ctx, delayMs);
  },
});

export const rebuildPosition = v.object({
  stage: v.string(),
  offset: v.number(),
  after: v.optional(v.string()),
  cursor: v.optional(v.string()),
  startedAt: v.optional(v.number()),
  again: v.boolean(),
});

export const setRebuilding = internalMutation({
  args: { rebuilding: v.boolean(), restarted: v.optional(v.boolean()), fresh: v.optional(v.boolean()), position: v.optional(rebuildPosition) },
  handler: async (ctx, { rebuilding, restarted, fresh, position }) => {
    const state = await refreshState(ctx);
    const fields = {
      rebuilding,
      rebuildHeartbeat: rebuilding ? Date.now() : undefined,
      ...(restarted ? { rebuildRestarts: (state?.rebuildRestarts ?? 0) + 1 } : rebuilding ? {} : { rebuildRestarts: undefined }),
      ...(fresh ? { rebuildFailures: undefined } : {}),
      ...(fresh || !rebuilding ? { rebuildRequested: undefined } : {}),
      ...(position ? { rebuildPosition: position } : rebuilding ? {} : { rebuildPosition: undefined }),
    };
    if (state) await ctx.db.patch(state._id, fields);
    else await ctx.db.insert('view_state', { name: 'refresh', scheduled: false, baseline: [], ...fields });
    if (!rebuilding && state?.rebuildRequested) await ctx.scheduler.runAfter(0, internal.views.rebuildAll, {});
  },
});

export const requestAnotherRebuild = internalMutation({
  args: {},
  handler: async (ctx) => {
    const state = await refreshState(ctx);
    if (state?.rebuilding) await ctx.db.patch(state._id, { rebuildRequested: true });
    else await ctx.scheduler.runAfter(0, internal.views.rebuildAll, {});
  },
});

async function rebuildTarget(ctx: ActionCtx, label: string, hints: { kind: string; key: string }[], build: () => Promise<unknown>): Promise<void> {
  try {
    await build();
  } catch (error) {
    console.error(`views: the full rebuild could not build ${label}; left pending for the refresh`, error);
    await ctx.runMutation(internal.views.requeueHints, { hints });
  }
}

const REFERENCE_TABLE_HINTS = ['records', 'standards', 'qualifying_totals', 'intl_rankings'].map((key) => ({ kind: 'table', key }));

export const rebuildStage = internalAction({
  args: rebuildStageArgs,
  handler: async (ctx, args): Promise<string> => {
    const startedAt = Date.now();
    const overBudget = () => Date.now() - startedAt > STAGE_BUDGET_MS;
    const position =
      args.startedAt === undefined
        ? undefined
        : { stage: args.stage, offset: args.offset, after: args.after, cursor: args.cursor, startedAt: args.startedAt, again: args.again };
    await ctx.runMutation(internal.views.setRebuilding, { rebuilding: true, position });
    const next = async (stage: RebuildStage, offset: number, at: { after?: string; cursor?: string } = {}) => {
      await ctx.scheduler.runAfter(0, internal.views.rebuildStage, { ...args, stage, offset, after: at.after, cursor: at.cursor });
      return `${args.stage} -> ${stage}@${offset}`;
    };

    switch (args.stage) {
      case 'scan': {
        const resumed = args.cursor !== undefined;
        const names = new Set<string>(
          resumed ? directoryNames((await ctx.runQuery(internal.views.textViewAnyAge, { key: SCAN_NAMES_VIEW })) ?? '') : [],
        );
        const classes = new Set<string>(
          resumed ? parsedAs((await ctx.runQuery(internal.views.jsonViewAnyAge, { key: SCAN_CLASSES_VIEW })) ?? '[]', isStringList, 'the scanned classes') : [],
        );
        let cursor: string | null = args.cursor ?? null;
        for (;;) {
          const page: { names: string[]; classes: string[]; cursor: string; isDone: boolean } = await ctx.runQuery(
            internal.views.scanResultsPage,
            { cursor },
          );
          page.names.forEach((n) => names.add(n));
          page.classes.forEach((c) => classes.add(c));
          if (page.isDone) break;
          cursor = page.cursor;
          if (overBudget()) {
            await ctx.runMutation(internal.views.storeScratchText, { key: SCAN_NAMES_VIEW, chunks: textChunks(directoryText([...names].sort(compareCollated))) });
            await ctx.runMutation(internal.views.storeScratchJson, { key: SCAN_CLASSES_VIEW, chunks: jsonChunks([...classes]) });
            return await next('scan', 0, { cursor });
          }
        }
        const sortedNames = [...names].sort(compareCollated);
        await ctx.runMutation(internal.views.storeResultNames, { chunks: textChunks(directoryText(sortedNames)) });
        await rebuildSearchShards(ctx, sortedNames);
        await ctx.runMutation(internal.views.storeScratchJson, {
          key: REBUILD_CLASSES_VIEW,
          chunks: jsonChunks([...classes].sort()),
        });
        return await next('histories', 0);
      }
      case 'histories': {
        const text: string | null = await ctx.runQuery(internal.views.textViewAnyAge, { key: RESULT_NAMES_VIEW });
        const keys = [...new Set(directoryNames(text ?? '').map(normalizeName))].sort(compareBytes);
        let i = args.offset;
        for (; i < keys.length && !overBudget(); i += HISTORY_BATCH) {
          await ctx.runMutation(internal.views.buildHistories, { keys: keys.slice(i, i + HISTORY_BATCH) });
        }
        if (i < keys.length) return await next('histories', i);
        await ctx.runMutation(internal.views.markHistoriesReady, {});
        return await next('prune', 0);
      }
      case 'prune': {
        const text: string | null = await ctx.runQuery(internal.views.textViewAnyAge, { key: RESULT_NAMES_VIEW });
        const current = new Set(directoryNames(text ?? '').map(normalizeName));
        let after = args.after ?? '';
        for (;;) {
          const keys: string[] = await ctx.runQuery(internal.views.summaryKeysAfter, { after, limit: PRUNE_PAGE });
          const orphans = keys.filter((key) => !current.has(key));
          for (const batch of chunks(orphans, HISTORY_BATCH)) {
            await ctx.runMutation(internal.views.buildHistories, { keys: batch });
          }
          if (keys.length < PRUNE_PAGE) return await next('nat', 0);
          after = last(keys);
          if (overBudget()) return await next('prune', 0, { after });
        }
      }
      case 'nat': {
        const text: string | null = await ctx.runQuery(internal.views.jsonViewAnyAge, { key: REBUILD_CLASSES_VIEW });
        const classes = parsedAs(text ?? '[]', isStringList, 'the classes to rebuild');
        let i = args.offset;
        for (; i < classes.length && !overBudget(); i += 1) {
          const key = itemAt(classes, i);
          const [federation, ageCategory] = parsedAs(key, isTextPair, 'a class to rebuild');
          await rebuildTarget(ctx, natKey(federation, ageCategory), [{ kind: 'nat', key }], () =>
            ctx.runAction(internal.views.buildNat, { federation, ageCategory }),
          );
        }
        return i < classes.length ? await next('nat', i) : await next('meets', 0);
      }
      case 'meets': {
        let meets: string[];
        if (args.offset === 0) {
          meets = await discoverMeets(ctx);
          await ctx.runMutation(internal.views.storeMeetIndex, { chunks: jsonChunks(meets) });
        } else {
          meets = await loadMeetIndex(ctx);
        }
        let i = args.offset;
        for (; i < meets.length && !overBudget(); i += 1) {
          const meet = itemAt(meets, i);
          await rebuildTarget(ctx, `meet ${meet}`, [{ kind: 'meet', key: meet }], () => rebuildMeet(ctx, meet));
        }
        return i < meets.length ? await next('meets', i) : await next('reference', 0);
      }
      case 'reference': {
        await rebuildTarget(ctx, 'reference tables', [...REFERENCE_TABLE_HINTS, { kind: 'adaptive', key: '1' }], () =>
          ctx.runMutation(internal.views.buildReferenceTables, {}),
        );
        await rebuildTarget(ctx, 'club list', [{ kind: 'table', key: 'athletes' }], () => ctx.runAction(internal.views.buildClubs, {}));
        await rebuildTarget(ctx, 'WSO records', [{ kind: 'table', key: 'wso_records' }], () => ctx.runMutation(internal.views.buildWso, {}));
        await rebuildTarget(ctx, 'meet name index', [], () => ctx.runAction(internal.meetNames.buildMeetNames, {}));
        return await next('sweep', 0);
      }
      case 'sweep': {
        if (args.startedAt !== undefined) {
          let after = args.after ?? '';
          for (;;) {
            const page: { after: string | null; deleted: number } = await ctx.runMutation(internal.views.sweepViewsPage, {
              after,
              before: args.startedAt,
            });
            if (page.after === null) break;
            after = page.after;
            if (overBudget()) return await next('sweep', 0, { after });
          }
          while ((await ctx.runMutation(internal.views.deleteHintsUpdatedBefore, { before: args.startedAt })) === HINT_DELETE_BATCH) {
          }
        } else if (args.hints) {
          await deleteHandled(ctx, args.hints);
        }
        await ctx.runMutation(internal.views.setRebuilding, { rebuilding: false });
        await ctx.scheduler.runAfter(0, internal.views.refresh, {});
        return 'done';
      }
    }
  },
});

const REBUILD_HINT_MARGIN_MS = 60 * 1000;

export async function startRebuild(ctx: ActionCtx, options: { again: boolean; restarted?: boolean; from?: RebuildPosition | null }): Promise<void> {
  await ctx.runMutation(internal.views.setRebuilding, { rebuilding: true, restarted: options.restarted, fresh: !options.from });
  await ctx.runMutation(internal.views.queueRefresh, { delayMs: REBUILD_WAIT_MS });
  const from = options.from ?? null;
  const position = from
    ? { ...from, again: from.again || options.again }
    : { stage: 'scan' as const, offset: 0, again: options.again, startedAt: Date.now() - REBUILD_HINT_MARGIN_MS };
  await ctx.scheduler.runAfter(0, internal.views.rebuildStage, position);
}

export const rebuildAll = internalAction({
  args: {},
  handler: async (ctx): Promise<string> => {
    const begin: RefreshBegin = await ctx.runMutation(internal.views.beginRefresh, { lease: true, retry: false });
    if (begin.busy) {
      await ctx.scheduler.runAfter(REFRESH_BUSY_RETRY_MS, internal.views.rebuildAll, {});
      return 'a refresh is running; the rebuild starts when it ends';
    }
    try {
      if (begin.rebuilding && begin.rebuildHeartbeat !== null && Date.now() - begin.rebuildHeartbeat < REBUILD_STALE_MS) {
        await ctx.runMutation(internal.views.requestAnotherRebuild, {});
        return 'already running; another rebuild starts when it ends';
      }
      await startRebuild(ctx, { again: false });
      return 'scheduled';
    } finally {
      if (begin.lease !== null) await ctx.runMutation(internal.views.releaseRefresh, { lease: begin.lease });
    }
  },
});
