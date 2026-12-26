import * as Effect from 'effect/Effect';
import { isStringList, isTextPair, parsedAs, itemAt, last } from '../lib/json';
import { chunks } from '../lib/concurrency';
import { attempting, computing, rejectionOf, runHandler, type AttemptFailed } from '../lib/effects';
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery, type ActionCtx, type QueryCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { HISTORY_READY, writeHistories } from '../lib/history';
import { normalizeName } from '../lib/names';
import { compareBytes, compareCollated } from '../lib/sort';
import { INTERNAL_VIEW_PREFIXES, natHintKey, natKey, RESULT_NAMES_VIEW, viewDependencies } from '../lib/viewKeys';
import { deleteHeaderAndChunks, jsonChunks, readViewJsonAnyAge, readViewTextAnyAge, textChunks, writeView } from '../lib/views';
import { directoryNames, directoryText } from '../lib/directory';
import { listedInSource } from '../lib/results';
import { buildStats } from './builders';
import { discoverMeets, loadMeetIndex } from './meetIndex';
import { rebuildSearchShards } from './searchDirectory';
import { beginOrRetry, holdingLease } from './lease';
import { HINT_DELETE_BATCH, REBUILD_STAGES, REBUILD_STALE_MS, REBUILD_WAIT_MS, REFRESH_BUSY_RETRY_MS, type RebuildPosition, type RebuildStage, type RefreshBegin, STAGE_BUDGET_MS, refreshState, scheduleRefresh } from './shared';

const PAGE_SIZE = 8000;

export const scanResultsPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query('lifting_results').paginate({ cursor, numItems: PAGE_SIZE });
    const names = new Set<string>();
    const classes = new Set<string>();
    for (const row of page.page) {
      if (listedInSource(row)) names.add(row.name);
      if (row.federation !== undefined && row.age !== undefined) classes.add(natHintKey(row.federation, row.age));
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

export const rebuildMeet = Effect.fnUntraced(function* (ctx: ActionCtx, meet: string): Effect.fn.Return<void, AttemptFailed> {
  yield* attempting(() => ctx.runMutation(internal.views.buildMeet, { meet }));
  yield* attempting(() => ctx.runMutation(internal.views.buildMeetTimelines, { meet }));
  yield* buildStats(ctx, meet);
});

const REBUILD_CLASSES_VIEW = 'rebuild|classes';

const SCAN_NAMES_VIEW = 'rebuild|scan-names';

const SCAN_CLASSES_VIEW = 'rebuild|scan-classes';

const rebuildStageArgs = {
  stage: v.union(...REBUILD_STAGES.map((stage) => v.literal(stage))),
  offset: v.number(),
  after: v.optional(v.string()),
  cursor: v.optional(v.string()),
  again: v.boolean(),
  startedAt: v.number(),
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
    if (hint && hint.updatedAt >= since) return true;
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
  startedAt: v.number(),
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
      ...(position ? { rebuildPosition: position } : rebuilding && !fresh ? {} : { rebuildPosition: undefined }),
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

const rebuildTarget = <E>(ctx: ActionCtx, label: string, hints: { kind: string; key: string }[], build: Effect.Effect<unknown, E>) =>
  Effect.catchCause(build, (cause) => {
    console.error(`views: the full rebuild could not build ${label}; left pending for the refresh`, rejectionOf(cause));
    return attempting(() => ctx.runMutation(internal.views.requeueHints, { hints }));
  });

const REFERENCE_TABLE_HINTS = ['records', 'standards', 'qualifying_totals', 'intl_rankings'].map((key) => ({ kind: 'table', key }));

type ScannedPage = { names: string[]; classes: string[]; cursor: string; isDone: boolean };
type SweptPage = { after: string | null; deleted: number };

const runStage = Effect.fnUntraced(function* (ctx: ActionCtx, args: RebuildPosition) {
  const startedAt = Date.now();
  const overBudget = () => Date.now() - startedAt > STAGE_BUDGET_MS;
  yield* attempting(() => ctx.runMutation(internal.views.setRebuilding, { rebuilding: true, position: args }));
  const next = (stage: RebuildStage, offset: number, at: { after?: string; cursor?: string } = {}) =>
    attempting(() => ctx.scheduler.runAfter(0, internal.views.rebuildStage, { ...args, stage, offset, after: at.after, cursor: at.cursor })).pipe(
      Effect.as(`${args.stage} -> ${stage}@${offset}`),
    );
  const textView = (key: string) => attempting((): Promise<string | null> => ctx.runQuery(internal.views.textViewAnyAge, { key }));
  const jsonView = (key: string) => attempting((): Promise<string | null> => ctx.runQuery(internal.views.jsonViewAnyAge, { key }));

  switch (args.stage) {
    case 'scan': {
      const resumed = args.cursor !== undefined;
      const scannedNames = resumed ? yield* textView(SCAN_NAMES_VIEW) : null;
      const names = new Set<string>(directoryNames(scannedNames ?? ''));
      const scannedClasses = resumed ? yield* jsonView(SCAN_CLASSES_VIEW) : null;
      const classes = new Set<string>(yield* computing(() => parsedAs(scannedClasses ?? '[]', isStringList, 'the scanned classes')));
      let cursor: string | null = args.cursor ?? null;
      for (;;) {
        const page: ScannedPage = yield* attempting((): Promise<ScannedPage> => ctx.runQuery(internal.views.scanResultsPage, { cursor }));
        page.names.forEach((n) => names.add(n));
        page.classes.forEach((c) => classes.add(c));
        if (page.isDone) break;
        cursor = page.cursor;
        if (overBudget()) {
          yield* attempting(() => ctx.runMutation(internal.views.storeScratchText, { key: SCAN_NAMES_VIEW, chunks: textChunks(directoryText([...names].sort(compareCollated))) }));
          yield* attempting(() => ctx.runMutation(internal.views.storeScratchJson, { key: SCAN_CLASSES_VIEW, chunks: jsonChunks([...classes]) }));
          return yield* next('scan', 0, { cursor });
        }
      }
      const sortedNames = [...names].sort(compareCollated);
      yield* attempting(() => ctx.runMutation(internal.views.storeResultNames, { chunks: textChunks(directoryText(sortedNames)) }));
      yield* rebuildSearchShards(ctx, sortedNames);
      yield* attempting(() => ctx.runMutation(internal.views.storeScratchJson, { key: REBUILD_CLASSES_VIEW, chunks: jsonChunks([...classes].sort()) }));
      return yield* next('histories', 0);
    }
    case 'histories': {
      const text = yield* textView(RESULT_NAMES_VIEW);
      const keys = [...new Set(directoryNames(text ?? '').map(normalizeName))].sort(compareBytes);
      let i = args.offset;
      for (; i < keys.length && !overBudget(); i += HISTORY_BATCH) {
        yield* attempting(() => ctx.runMutation(internal.views.buildHistories, { keys: keys.slice(i, i + HISTORY_BATCH) }));
      }
      if (i < keys.length) return yield* next('histories', i);
      yield* attempting(() => ctx.runMutation(internal.views.markHistoriesReady, {}));
      return yield* next('prune', 0);
    }
    case 'prune': {
      const text = yield* textView(RESULT_NAMES_VIEW);
      const current = new Set(directoryNames(text ?? '').map(normalizeName));
      let after = args.after ?? '';
      for (;;) {
        const keys: string[] = yield* attempting((): Promise<string[]> => ctx.runQuery(internal.views.summaryKeysAfter, { after, limit: PRUNE_PAGE }));
        const orphans = keys.filter((key) => !current.has(key));
        for (const batch of chunks(orphans, HISTORY_BATCH)) {
          yield* attempting(() => ctx.runMutation(internal.views.buildHistories, { keys: batch }));
        }
        if (keys.length < PRUNE_PAGE) return yield* next('nat', 0);
        after = last(keys);
        if (overBudget()) return yield* next('prune', 0, { after });
      }
    }
    case 'nat': {
      const text = yield* jsonView(REBUILD_CLASSES_VIEW);
      const classes = yield* computing(() => parsedAs(text ?? '[]', isStringList, 'the classes to rebuild'));
      let i = args.offset;
      for (; i < classes.length && !overBudget(); i += 1) {
        const key = itemAt(classes, i);
        const [federation, ageCategory] = yield* computing(() => parsedAs(key, isTextPair, 'a class to rebuild'));
        yield* rebuildTarget(ctx, natKey(federation, ageCategory), [{ kind: 'nat', key }], attempting(() => ctx.runAction(internal.views.buildNat, { federation, ageCategory })));
      }
      return i < classes.length ? yield* next('nat', i) : yield* next('meets', 0);
    }
    case 'meets': {
      const meets = yield* (args.offset === 0 ? discoverMeets(ctx) : loadMeetIndex(ctx));
      if (args.offset === 0) yield* attempting(() => ctx.runMutation(internal.views.storeMeetIndex, { chunks: jsonChunks(meets) }));
      let i = args.offset;
      for (; i < meets.length && !overBudget(); i += 1) {
        const meet = itemAt(meets, i);
        yield* rebuildTarget(ctx, `meet ${meet}`, [{ kind: 'meet', key: meet }], rebuildMeet(ctx, meet));
      }
      return i < meets.length ? yield* next('meets', i) : yield* next('reference', 0);
    }
    case 'reference': {
      yield* rebuildTarget(ctx, 'reference tables', [...REFERENCE_TABLE_HINTS, { kind: 'adaptive', key: '1' }], attempting(() => ctx.runMutation(internal.views.buildReferenceTables, {})));
      yield* rebuildTarget(ctx, 'club list', [{ kind: 'table', key: 'athletes' }], attempting(() => ctx.runAction(internal.views.buildClubs, {})));
      yield* rebuildTarget(ctx, 'WSO records', [{ kind: 'table', key: 'wso_records' }], attempting(() => ctx.runMutation(internal.views.buildWso, {})));
      yield* rebuildTarget(ctx, 'meet name index', [], attempting(() => ctx.runAction(internal.meetNames.buildMeetNames, {})));
      return yield* next('sweep', 0);
    }
    case 'sweep': {
      let after = args.after ?? '';
      for (;;) {
        const page: SweptPage = yield* attempting((): Promise<SweptPage> => ctx.runMutation(internal.views.sweepViewsPage, { after, before: args.startedAt }));
        if (page.after === null) break;
        after = page.after;
        if (overBudget()) return yield* next('sweep', 0, { after });
      }
      const deleteOldHints = attempting((): Promise<number> => ctx.runMutation(internal.views.deleteHintsUpdatedBefore, { before: args.startedAt }));
      while ((yield* deleteOldHints) === HINT_DELETE_BATCH) {
      }
      yield* attempting(() => ctx.runMutation(internal.views.setRebuilding, { rebuilding: false }));
      yield* attempting(() => ctx.scheduler.runAfter(0, internal.views.refresh, {}));
      return 'done';
    }
  }
});

export const rebuildStage = internalAction({
  args: rebuildStageArgs,
  handler: (ctx, args): Promise<string> => runHandler(runStage(ctx, args)),
});

const REBUILD_HINT_MARGIN_MS = 60 * 1000;

export const startRebuild = Effect.fnUntraced(function* (ctx: ActionCtx, options: { again: boolean; restarted?: boolean; from?: RebuildPosition | null }): Effect.fn.Return<void, AttemptFailed> {
  yield* attempting(() => ctx.runMutation(internal.views.setRebuilding, { rebuilding: true, restarted: options.restarted, fresh: !options.from }));
  yield* attempting(() => ctx.runMutation(internal.views.queueRefresh, { delayMs: REBUILD_WAIT_MS }));
  const from = options.from ?? null;
  const position = from
    ? { ...from, again: from.again || options.again }
    : { stage: 'scan' as const, offset: 0, again: options.again, startedAt: Date.now() - REBUILD_HINT_MARGIN_MS };
  yield* attempting(() => ctx.scheduler.runAfter(0, internal.views.rebuildStage, position));
});

const startUnlessRunning = Effect.fnUntraced(function* (ctx: ActionCtx, begin: RefreshBegin) {
  if (begin.rebuilding && begin.rebuildHeartbeat !== null && Date.now() - begin.rebuildHeartbeat < REBUILD_STALE_MS) {
    yield* attempting(() => ctx.runMutation(internal.views.requestAnotherRebuild, {}));
    return 'already running; another rebuild starts when it ends';
  }
  yield* startRebuild(ctx, { again: false });
  return 'scheduled';
});

const rebuildEverything = Effect.fnUntraced(function* (ctx: ActionCtx) {
  const begin = yield* beginOrRetry(ctx, internal.views.rebuildAll, { retry: false });
  if (begin.busy) {
    yield* attempting(() => ctx.scheduler.runAfter(REFRESH_BUSY_RETRY_MS, internal.views.rebuildAll, {}));
    return 'a refresh is running; the rebuild starts when it ends';
  }
  return yield* holdingLease(ctx, begin, startUnlessRunning(ctx, begin));
});

export const rebuildAll = internalAction({
  args: {},
  handler: (ctx): Promise<string> => runHandler(rebuildEverything(ctx)),
});
