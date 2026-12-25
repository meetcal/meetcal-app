import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { syncMeetNames } from '../meetNames';
import { isStringList, isTextPair, parsedAs } from '../lib/json';
import { chunks } from '../lib/concurrency';
import { attempting, computing, rejectionOf, runHandler, type AttemptFailed } from '../lib/effects';
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { compareBytes } from '../lib/sort';
import { athleteChangeAffects, earliestSince, meetKey, natKey, SEARCH_SHARD_SIZES_VIEW } from '../lib/viewKeys';
import { readViewJsonAnyAge, viewHeader } from '../lib/views';
import { buildStats } from './builders';
import { loadMeetIndex } from './meetIndex';
import { rebuildMeet, startRebuild } from './rebuild';
import { applyPendingShardChanges } from './searchDirectory';
import { beginOrRetry, deleteHandled, holdingLease } from './lease';
import { type Hint, type HintPage, REBUILD_STAGES, REFRESH_DELAY_MS, REBUILD_STALE_MS, REBUILD_WAIT_MS, REFRESH_BUSY_RETRY_MS, type RebuildPosition, type RefreshBegin, STAGE_BUDGET_MS, refreshState } from './shared';
import { HOUR_MS } from '../lib/dates';

const MAX_TARGETED_HINTS = 2000;

const MAX_REFRESH_HINTS = 3500;

const CHEAP_HINT_KINDS: ReadonlySet<string> = new Set(['athlete', 'name']);

const RESULT_NAMES_SYNC_BATCH = 500;

const MEETS_PER_EXISTENCE_CHECK = 200;

const REFRESH_LEASE_MS = 11 * 60 * 1000;

function storedPosition(position: { stage: string; offset: number; after?: string; cursor?: string; startedAt: number; again: boolean } | undefined): RebuildPosition | null {
  if (!position) return null;
  const stage = REBUILD_STAGES.find((s) => s === position.stage);
  return stage === undefined ? null : { ...position, stage };
}

export const beginRefresh = internalMutation({
  args: { lease: v.optional(v.boolean()), retry: v.optional(v.boolean()) },
  handler: async (ctx, args): Promise<RefreshBegin> => {
    const state = await refreshState(ctx);
    const now = Date.now();
    const held = state?.refreshLease !== undefined && now - state.refreshLease < REFRESH_LEASE_MS;
    if (args.lease && held) {
      if (args.retry !== false) {
        await ctx.scheduler.runAfter(REFRESH_BUSY_RETRY_MS, internal.views.refresh, {});
        if (state) await ctx.db.patch(state._id, { scheduled: true });
      }
      return { rebuilding: false, rebuildHeartbeat: null, rebuildPosition: null, lease: null, busy: true };
    }
    const lease = args.lease ? now : null;
    if (state) await ctx.db.patch(state._id, { scheduled: false, ...(lease !== null ? { refreshLease: lease } : {}) });
    else if (lease !== null) await ctx.db.insert('view_state', { name: 'refresh', scheduled: false, baseline: [], refreshLease: lease });
    return {
      rebuilding: state?.rebuilding ?? false,
      rebuildHeartbeat: state?.rebuildHeartbeat ?? null,
      rebuildPosition: storedPosition(state?.rebuildPosition),
      lease,
      busy: false,
    };
  },
});

export const pendingHints = internalQuery({
  args: { after: v.optional(v.number()) },
  handler: async (ctx, { after }): Promise<HintPage> => {
    const all =
      after === undefined
        ? await ctx.db.query('view_hints').take(MAX_REFRESH_HINTS + 1)
        : await ctx.db
            .query('view_hints')
            .withIndex('by_creation_time', (q) => q.gt('_creationTime', after))
            .take(MAX_REFRESH_HINTS + 1);
    const rows = all.slice(0, MAX_REFRESH_HINTS);
    const costly = rows.filter((h) => !CHEAP_HINT_KINDS.has(h.kind) && !h.retry).length;
    return {
      hints: rows.map((h) => ({ id: h._id, kind: h.kind, key: h.key, seq: h.seq ?? 0, since: h.since })),
      overflow: costly > MAX_TARGETED_HINTS,
      more: all.length > MAX_REFRESH_HINTS,
      lastRead: rows[rows.length - 1]?._creationTime ?? null,
    };
  },
});

export const releaseRefresh = internalMutation({
  args: { lease: v.number() },
  handler: async (ctx, { lease }) => {
    const state = await refreshState(ctx);
    if (state?.refreshLease === lease) await ctx.db.patch(state._id, { refreshLease: undefined });
  },
});

const MEETS_PER_KEY_CHECK = 100;

type RosterListing = { meet: string; keys: string[]; statsMeta: string | null };

export const meetsListingAny = internalQuery({
  args: { meets: v.array(v.string()), keys: v.array(v.string()) },
  handler: async (ctx, { meets, keys }): Promise<RosterListing[]> => {
    const wanted = new Set(keys);
    const listed = await Promise.all(
      meets.map(async (meet) => {
        const roster = parsedAs((await readViewJsonAnyAge(ctx, meetKey(meet, 'keys'))) ?? '[]', isStringList, `the roster keys of ${meet}`);
        const matched = roster.filter((key) => wanted.has(key));
        if (matched.length === 0) return null;
        const stats = await viewHeader(ctx, meetKey(meet, 'stats'));
        return { meet, keys: matched, statsMeta: stats?.meta ?? null };
      }),
    );
    return listed.filter((listing): listing is RosterListing => listing !== null);
  },
});

export const deleteHints = internalMutation({
  args: { hints: v.array(v.object({ id: v.string(), seq: v.number() })) },
  handler: async (ctx, { hints }) => {
    let deleted = 0;
    for (const { id, seq } of hints) {
      const hintId = ctx.db.normalizeId('view_hints', id);
      const hint = hintId ? await ctx.db.get(hintId) : null;
      if (hint && (hint.seq ?? 0) === seq) {
        await ctx.db.delete(hint._id);
        deleted += 1;
      }
    }
    return deleted;
  },
});

export const requeueHints = internalMutation({
  args: { hints: v.array(v.object({ kind: v.string(), key: v.string() })) },
  handler: async (ctx, { hints }) => {
    const updatedAt = Date.now();
    for (const { kind, key } of hints) {
      const existing = await ctx.db
        .query('view_hints')
        .withIndex('by_kind_key', (q) => q.eq('kind', kind).eq('key', key))
        .first();
      if (existing) await ctx.db.patch(existing._id, { seq: (existing.seq ?? 0) + 1, updatedAt, retry: true });
      else await ctx.db.insert('view_hints', { kind, key, seq: 0, updatedAt, retry: true });
    }
    const state = await refreshState(ctx);
    if (state) await ctx.db.patch(state._id, { rebuildFailures: (state.rebuildFailures ?? 0) + 1 });
  },
});

export const clearRebuildFailures = internalMutation({
  args: {},
  handler: async (ctx) => {
    const state = await refreshState(ctx);
    if (state?.rebuildFailures !== undefined) await ctx.db.patch(state._id, { rebuildFailures: undefined });
  },
});

type Counts = Record<string, number>;

export const refresh = internalAction({
  args: { after: v.optional(v.number()) },
  handler: (ctx, { after }): Promise<Counts> => runHandler(runRefresh(ctx, after)),
});

const HINT_BACKLOG_ALERT_MS = 2 * HOUR_MS;

const REBUILD_RESTART_ALERT = 2;

export const refreshHealth = internalQuery({
  args: {},
  handler: async (ctx) => {
    const oldest = await ctx.db.query('view_hints').withIndex('by_updatedAt').first();
    const state = await refreshState(ctx);
    return {
      oldestHintAt: oldest?.updatedAt ?? null,
      rebuildRestarts: state?.rebuildRestarts ?? 0,
      rebuildFailures: state?.rebuildFailures ?? 0,
    };
  },
});

type RefreshHealth = { oldestHintAt: number | null; rebuildRestarts: number; rebuildFailures: number };

class ViewsBehind extends Data.TaggedError('ViewsBehind')<{ message: string }> {
  override readonly name = 'Error';
}

const refreshAndCheck = Effect.fnUntraced(function* (ctx: ActionCtx) {
  const result = yield* runRefresh(ctx);
  const shardSizes = yield* attempting((): Promise<string | null> => ctx.runQuery(internal.views.jsonViewAnyAge, { key: SEARCH_SHARD_SIZES_VIEW }));
  if (shardSizes === null) result.searchShards = yield* attempting((): Promise<number> => ctx.runAction(internal.views.buildSearchShards, {}));
  const health = yield* attempting((): Promise<RefreshHealth> => ctx.runQuery(internal.views.refreshHealth, {}));
  const problems: string[] = [];
  if ((result.failed ?? 0) > 0) {
    problems.push(`${result.failed} view build(s) failed and stay pending`);
  }
  if (health.oldestHintAt !== null && Date.now() - health.oldestHintAt > HINT_BACKLOG_ALERT_MS) {
    problems.push(`a write has waited ${Math.round((Date.now() - health.oldestHintAt) / 60_000)} minutes for its views to refresh`);
  }
  if (health.rebuildFailures > 0) {
    problems.push(`the last full rebuild could not build ${health.rebuildFailures} group(s) of views, and no refresh has rebuilt them since`);
  }
  if (health.rebuildRestarts >= REBUILD_RESTART_ALERT) {
    problems.push(`the full rebuild has stopped and been restarted ${health.rebuildRestarts} times`);
  }
  if (problems.length) return yield* new ViewsBehind({ message: `views are behind: ${problems.join('; ')} (see the Convex logs for views:refresh and views:rebuildStage)` });
  return result;
});

export const refreshJob = internalAction({
  args: {},
  handler: (ctx): Promise<Counts> => runHandler(refreshAndCheck(ctx)),
});

const runRefresh = Effect.fnUntraced(function* (ctx: ActionCtx, after?: number): Effect.fn.Return<Counts, AttemptFailed> {
  const begin = yield* beginOrRetry(ctx, internal.views.refresh);
  if (begin.busy) return { busy: 1 };
  return yield* holdingLease(ctx, begin, refreshWith(ctx, begin, after));
});

const syncDirectory = Effect.fnUntraced(function* (ctx: ActionCtx, names: string[]) {
  for (const batch of chunks(names, RESULT_NAMES_SYNC_BATCH)) {
    yield* attempting(() => ctx.runMutation(internal.views.syncResultNames, { names: batch }));
  }
  yield* applyPendingShardChanges(ctx);
});

const refreshWith = Effect.fnUntraced(function* (ctx: ActionCtx, begin: RefreshBegin, after: number | undefined): Effect.fn.Return<Counts, AttemptFailed> {
  const rebuildAlive = begin.rebuildHeartbeat !== null && Date.now() - begin.rebuildHeartbeat < REBUILD_STALE_MS;
  if (begin.rebuilding && rebuildAlive) {
    yield* attempting(() => ctx.runMutation(internal.views.queueRefresh, { delayMs: REBUILD_WAIT_MS }));
    return { waiting: 1 };
  }
  if (begin.rebuilding) {
    const from = begin.rebuildPosition;
    console.error(
      `views: the full rebuild stopped (last stage began ${begin.rebuildHeartbeat === null ? 'never' : new Date(begin.rebuildHeartbeat).toISOString()}); ` +
        (from ? `resuming it at ${from.stage}@${from.offset}${from.after !== undefined ? ` after ${from.after}` : ''}` : 'starting it again'),
    );
    yield* startRebuild(ctx, { again: true, restarted: true, from });
    return { restarted: 1 };
  }
  const page = yield* attempting((): Promise<HintPage> => ctx.runQuery(internal.views.pendingHints, after === undefined ? {} : { after }));
  if (page.hints.length === 0) return { hints: 0 };
  if (page.overflow) {
    yield* startRebuild(ctx, { again: true });
    return { full: 1 };
  }
  const result = yield* refreshTargets(ctx, page.hints);
  const { lastRead } = page;
  if (page.more && result.deferred === 0 && lastRead !== null) {
    yield* attempting(() => ctx.scheduler.runAfter(0, internal.views.refresh, { after: lastRead }));
    return { ...result, more: 1 };
  }
  return result;
});

const REFERENCE_TABLES: ReadonlySet<string> = new Set(['records', 'standards', 'qualifying_totals', 'intl_rankings']);

const refreshTargets = Effect.fnUntraced(function* (ctx: ActionCtx, hints: readonly Hint[]): Effect.fn.Return<Counts, AttemptFailed> {
  const started = Date.now();
  const overBudget = () => Date.now() - started > STAGE_BUDGET_MS;
  let deferred = false;
  let rebuilt = 0;
  let handled = 0;
  let kept = 0;
  const failed: string[] = [];
  const build = <E>(label: string, work: Effect.Effect<unknown, E>): Effect.Effect<boolean> =>
    Effect.matchCause(work, {
      onSuccess: () => {
        rebuilt += 1;
        return true;
      },
      onFailure: (cause) => {
        console.error(`views: could not rebuild ${label}; its changes stay pending`, rejectionOf(cause));
        failed.push(label);
        return false;
      },
    });
  const done = (covered: readonly Hint[]) =>
    deleteHandled(ctx, covered).pipe(
      Effect.map((outcome) => {
        handled += outcome.deleted;
        kept += outcome.kept;
      }),
    );
  const inBudget = () => {
    if (!deferred && overBudget()) deferred = true;
    return !deferred;
  };
  const ofKind = (kind: string) => hints.filter((h) => h.kind === kind);

  const natCovered: Hint[] = [];
  for (const hint of ofKind('nat')) {
    if (!inBudget()) break;
    const [federation, ageCategory] = yield* computing(() => parsedAs(hint.key, isTextPair, 'a national ranking hint'));
    if (yield* build(natKey(federation, ageCategory), attempting(() => ctx.runAction(internal.views.buildNat, { federation, ageCategory })))) {
      natCovered.push(hint);
    }
  }
  yield* done(natCovered);

  const meetHints = ofKind('meet');
  const athleteHints = ofKind('athlete');
  const index = meetHints.length + athleteHints.length > 0 && inBudget() ? yield* loadMeetIndex(ctx) : [];
  const failedMeets = new Set<string>();
  const hintedMeets = new Set(meetHints.map((h) => h.key));
  if (meetHints.length > 0 && inBudget()) {
    const hinted = [...hintedMeets].sort(compareBytes);
    const known = new Set<string>();
    for (let i = 0; i < hinted.length; i += MEETS_PER_EXISTENCE_CHECK) {
      const found = yield* attempting((): Promise<string[]> => ctx.runQuery(internal.views.meetsWithViews, { meets: hinted.slice(i, i + MEETS_PER_EXISTENCE_CHECK) }));
      for (const meet of found) known.add(meet);
    }
    const unlisted = hinted.filter((meet) => !known.has(meet));
    const indexed = new Set(index);
    const add = [...known].filter((meet) => !indexed.has(meet));
    const remove = unlisted.filter((meet) => indexed.has(meet));
    if (add.length + remove.length > 0) yield* attempting(() => ctx.runMutation(internal.views.patchMeetIndex, { add, remove }));
    const covered = new Set<string>();
    for (let i = 0; i < unlisted.length; i += 50) {
      const batch = unlisted.slice(i, i + 50);
      if (yield* build(`views of ${batch.length} meet(s) with no row or roster`, attempting(() => ctx.runMutation(internal.views.deleteMeetViews, { meets: batch })))) {
        batch.forEach((meet) => covered.add(meet));
      }
    }
    for (const meet of hinted) {
      if (!known.has(meet)) continue;
      if (!inBudget()) break;
      if (yield* build(`meet ${meet}`, rebuildMeet(ctx, meet))) covered.add(meet);
      else failedMeets.add(meet);
    }
    const meetNamesSynced = yield* build('meet name index', attempting(() => syncMeetNames(ctx, hinted)));
    yield* done(meetHints.filter((h) => meetNamesSynced && covered.has(h.key)));
  }

  if (athleteHints.length > 0 && inBudget()) {
    const since = new Map<string, string | undefined>();
    for (const hint of athleteHints) since.set(hint.key, since.has(hint.key) ? earliestSince(since.get(hint.key), hint.since) : hint.since);
    const keys = [...since.keys()];
    const listings: RosterListing[] = [];
    for (let i = 0; i < index.length && inBudget(); i += MEETS_PER_KEY_CHECK) {
      listings.push(...(yield* attempting((): Promise<RosterListing[]> => ctx.runQuery(internal.views.meetsListingAny, { meets: index.slice(i, i + MEETS_PER_KEY_CHECK), keys }))));
    }
    if (!deferred) {
      const blocked = new Set<string>();
      for (const listing of listings) {
        if (hintedMeets.has(listing.meet)) {
          if (failedMeets.has(listing.meet) || deferred) listing.keys.forEach((key) => blocked.add(key));
          continue;
        }
        if (!inBudget()) {
          listing.keys.forEach((key) => blocked.add(key));
          continue;
        }
        const stats = listing.keys.some((key) => athleteChangeAffects('stats', since.get(key), listing.statsMeta ?? undefined));
        const timelines = attempting(() => ctx.runMutation(internal.views.buildMeetTimelines, { meet: listing.meet, changed: listing.keys }));
        const ok = yield* build(
          `${stats ? 'timelines and stats' : 'timelines'} of ${listing.meet}`,
          stats ? Effect.andThen(timelines, buildStats(ctx, listing.meet)) : timelines,
        );
        if (!ok) listing.keys.forEach((key) => blocked.add(key));
      }
      yield* done(athleteHints.filter((h) => !blocked.has(h.key)));
    }
  }

  const tableHints = ofKind('table');
  const referenceHints = [...tableHints.filter((h) => REFERENCE_TABLES.has(h.key)), ...ofKind('adaptive')];
  if (referenceHints.length > 0 && inBudget()) {
    if (yield* build('reference tables', attempting(() => ctx.runMutation(internal.views.buildReferenceTables, {})))) yield* done(referenceHints);
  }
  const clubHints = tableHints.filter((h) => h.key === 'athletes');
  if (clubHints.length > 0 && inBudget()) {
    if (yield* build('club list', attempting(() => ctx.runAction(internal.views.buildClubs, {})))) yield* done(clubHints);
  }
  const wsoHints = tableHints.filter((h) => h.key === 'wso_records');
  if (wsoHints.length > 0 && inBudget()) {
    if (yield* build('WSO records', attempting(() => ctx.runMutation(internal.views.buildWso, {})))) yield* done(wsoHints);
  }

  const nameHints = ofKind('name');
  if (nameHints.length > 0 && inBudget()) {
    const names = [...new Set(nameHints.map((h) => h.key))];
    if (yield* build('search directory', syncDirectory(ctx, names))) yield* done(nameHints);
  }

  const readKinds = new Set(['nat', 'meet', 'athlete', 'adaptive', 'name']);
  const builtTables = new Set([...REFERENCE_TABLES, 'athletes', 'wso_records']);
  yield* done(hints.filter((h) => (h.kind === 'table' ? !builtTables.has(h.key) : !readKinds.has(h.kind))));

  if (deferred || kept > 0) yield* attempting(() => ctx.runMutation(internal.views.queueRefresh, { delayMs: REFRESH_DELAY_MS }));
  if (!deferred && failed.length === 0) yield* attempting(() => ctx.runMutation(internal.views.clearRebuildFailures, {}));
  return { hints: hints.length, handled, kept, rebuilt, failed: failed.length, deferred: deferred ? 1 : 0 };
});
