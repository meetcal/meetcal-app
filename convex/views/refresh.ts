import { syncMeetNames } from '../meetNames';
import { isStringList, isTextPair, parsedAs } from '../lib/json';
import { chunks } from '../lib/concurrency';
import type { FunctionReference } from 'convex/server';
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { compareBytes } from '../lib/sort';
import { athleteChangeAffects, earliestSince, meetKey, natKey, SEARCH_SHARD_SIZES_VIEW } from '../lib/viewKeys';
import { readViewJsonAnyAge, viewHeader } from '../lib/views';
import { buildStats } from './builders';
import { loadMeetIndex } from './meetIndex';
import { rebuildMeet, startRebuild } from './rebuild';
import { applyPendingShardChanges } from './searchDirectory';
import { HINT_DELETE_BATCH, type Hint, type HintPage, REBUILD_STAGES, REBUILD_STALE_MS, REBUILD_WAIT_MS, REFRESH_BUSY_RETRY_MS, type RebuildPosition, type RefreshBegin, STAGE_BUDGET_MS } from './shared';

const REFRESH_DELAY_MS = 5000;

const MAX_TARGETED_HINTS = 2000;

const MAX_REFRESH_HINTS = 3500;

const CHEAP_HINT_KINDS: ReadonlySet<string> = new Set(['athlete', 'name']);

const RESULT_NAMES_SYNC_BATCH = 500;

const MEETS_PER_EXISTENCE_CHECK = 200;

const REFRESH_LEASE_MS = 11 * 60 * 1000;

export async function refreshState(ctx: QueryCtx) {
  return await ctx.db
    .query('view_state')
    .withIndex('by_name', (q) => q.eq('name', 'refresh'))
    .unique();
}

export async function scheduleRefresh(ctx: MutationCtx, delayMs: number = REFRESH_DELAY_MS): Promise<void> {
  const state = await refreshState(ctx);
  if (state?.scheduled) return;
  await ctx.scheduler.runAfter(delayMs, internal.views.refresh, {});
  if (state) await ctx.db.patch(state._id, { scheduled: true });
  else await ctx.db.insert('view_state', { name: 'refresh', scheduled: true, baseline: [] });
}

function storedPosition(position: { stage: string; offset: number; after?: string; cursor?: string; startedAt?: number; again: boolean } | undefined): RebuildPosition | null {
  if (!position || position.startedAt === undefined) return null;
  const stage = REBUILD_STAGES.find((s) => s === position.stage);
  return stage === undefined ? null : { ...position, stage, startedAt: position.startedAt };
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

type HintRef = { id: string; seq: number };

const WRITE_CONFLICT = /changed while this mutation was being run/;

function isWriteConflict(error: unknown): boolean {
  return error instanceof Error && WRITE_CONFLICT.test(error.message);
}

async function deleteOrKeep(ctx: ActionCtx, hints: readonly HintRef[]): Promise<{ deleted: number; kept: HintRef[] }> {
  try {
    return { deleted: await ctx.runMutation(internal.views.deleteHints, { hints: hints.map(({ id, seq }) => ({ id, seq })) }), kept: [] };
  } catch (error) {
    if (!isWriteConflict(error)) {
      console.error(`views: could not delete ${hints.length} handled hint(s); the next refresh handles them`, error);
      return { deleted: 0, kept: [...hints] };
    }
    if (hints.length <= 1) {
      console.warn(`views: kept ${hints.length} hint(s) a write changed on every try to delete them; the next refresh handles them`, error);
      return { deleted: 0, kept: [...hints] };
    }
    const half = Math.ceil(hints.length / 2);
    const first = await deleteOrKeep(ctx, hints.slice(0, half));
    const second = await deleteOrKeep(ctx, hints.slice(half));
    return { deleted: first.deleted + second.deleted, kept: [...first.kept, ...second.kept] };
  }
}

export async function deleteHandled(ctx: ActionCtx, hints: readonly HintRef[]): Promise<{ deleted: number; kept: number }> {
  let deleted = 0;
  let kept = 0;
  for (const batch of chunks(hints, HINT_DELETE_BATCH)) {
    const outcome = await deleteOrKeep(ctx, batch);
    deleted += outcome.deleted;
    kept += outcome.kept.length;
  }
  return { deleted, kept };
}

export const refresh = internalAction({
  args: { after: v.optional(v.number()) },
  handler: async (ctx, { after }): Promise<Record<string, number>> => await runRefresh(ctx, after),
});

const HINT_BACKLOG_ALERT_MS = 2 * 60 * 60 * 1000;

const REBUILD_RESTART_ALERT = 2;

export const refreshHealth = internalQuery({
  args: {},
  handler: async (ctx) => {
    const legacy = await ctx.db
      .query('view_hints')
      .withIndex('by_updatedAt', (q) => q.eq('updatedAt', undefined))
      .first();
    const dated = await ctx.db
      .query('view_hints')
      .withIndex('by_updatedAt', (q) => q.gte('updatedAt', 0))
      .first();
    const oldest = [legacy?._creationTime, dated?.updatedAt].filter((t): t is number => t !== undefined);
    const state = await refreshState(ctx);
    return {
      oldestHintAt: oldest.length ? Math.min(...oldest) : null,
      rebuildRestarts: state?.rebuildRestarts ?? 0,
      rebuildFailures: state?.rebuildFailures ?? 0,
    };
  },
});

export const refreshJob = internalAction({
  args: {},
  handler: async (ctx): Promise<Record<string, number>> => {
    const result = await runRefresh(ctx);
    if ((await ctx.runQuery(internal.views.jsonViewAnyAge, { key: SEARCH_SHARD_SIZES_VIEW })) === null) {
      result.searchShards = await ctx.runAction(internal.views.buildSearchShards, {});
    }
    const health: { oldestHintAt: number | null; rebuildRestarts: number; rebuildFailures: number } = await ctx.runQuery(
      internal.views.refreshHealth,
      {},
    );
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
    if (problems.length) throw new Error(`views are behind: ${problems.join('; ')} (see the Convex logs for views:refresh and views:rebuildStage)`);
    return result;
  },
});

export async function beginOrRetry(ctx: ActionCtx, job: FunctionReference<'action', 'internal'>, options: { retry?: boolean } = {}): Promise<RefreshBegin> {
  try {
    return await ctx.runMutation(internal.views.beginRefresh, { lease: true, ...options });
  } catch (error) {
    await ctx.scheduler.runAfter(REFRESH_BUSY_RETRY_MS, job, {});
    throw error;
  }
}

async function runRefresh(ctx: ActionCtx, after?: number): Promise<Record<string, number>> {
  const begin = await beginOrRetry(ctx, internal.views.refresh);
  if (begin.busy) return { busy: 1 };
  try {
    return await refreshWith(ctx, begin, after);
  } finally {
    if (begin.lease !== null) await ctx.runMutation(internal.views.releaseRefresh, { lease: begin.lease });
  }
}

async function refreshWith(ctx: ActionCtx, begin: RefreshBegin, after: number | undefined): Promise<Record<string, number>> {
  const rebuildAlive = begin.rebuildHeartbeat !== null && Date.now() - begin.rebuildHeartbeat < REBUILD_STALE_MS;
  if (begin.rebuilding && rebuildAlive) {
    await ctx.runMutation(internal.views.queueRefresh, { delayMs: REBUILD_WAIT_MS });
    return { waiting: 1 };
  }
  if (begin.rebuilding) {
    const from = begin.rebuildPosition;
    console.error(
      `views: the full rebuild stopped (last stage began ${begin.rebuildHeartbeat === null ? 'never' : new Date(begin.rebuildHeartbeat).toISOString()}); ` +
        (from ? `resuming it at ${from.stage}@${from.offset}${from.after !== undefined ? ` after ${from.after}` : ''}` : 'starting it again'),
    );
    await startRebuild(ctx, { again: true, restarted: true, from });
    return { restarted: 1 };
  }
  const page: HintPage = await ctx.runQuery(internal.views.pendingHints, after === undefined ? {} : { after });
  if (page.hints.length === 0) return { hints: 0 };
  if (page.overflow) {
    await startRebuild(ctx, { again: true });
    return { full: 1 };
  }
  const result = await refreshTargets(ctx, page.hints);
  if (page.more && result.deferred === 0 && page.lastRead !== null) {
    await ctx.scheduler.runAfter(0, internal.views.refresh, { after: page.lastRead });
    return { ...result, more: 1 };
  }
  return result;
}

const REFERENCE_TABLES: ReadonlySet<string> = new Set(['records', 'standards', 'qualifying_totals', 'intl_rankings']);

async function refreshTargets(ctx: ActionCtx, hints: readonly Hint[]): Promise<Record<string, number>> {
  const started = Date.now();
  const overBudget = () => Date.now() - started > STAGE_BUDGET_MS;
  let deferred = false;
  let rebuilt = 0;
  let handled = 0;
  let kept = 0;
  const failed: string[] = [];
  const build = async (label: string, run: () => Promise<unknown>): Promise<boolean> => {
    try {
      await run();
      rebuilt += 1;
      return true;
    } catch (error) {
      console.error(`views: could not rebuild ${label}; its changes stay pending`, error);
      failed.push(label);
      return false;
    }
  };
  const done = async (covered: readonly Hint[]) => {
    const outcome = await deleteHandled(ctx, covered);
    handled += outcome.deleted;
    kept += outcome.kept;
  };
  const inBudget = () => {
    if (!deferred && overBudget()) deferred = true;
    return !deferred;
  };
  const ofKind = (kind: string) => hints.filter((h) => h.kind === kind);

  const natCovered: Hint[] = [];
  for (const hint of ofKind('nat')) {
    if (!inBudget()) break;
    const [federation, ageCategory] = parsedAs(hint.key, isTextPair, 'a national ranking hint');
    if (await build(natKey(federation, ageCategory), () => ctx.runAction(internal.views.buildNat, { federation, ageCategory }))) {
      natCovered.push(hint);
    }
  }
  await done(natCovered);

  const meetHints = ofKind('meet');
  const athleteHints = ofKind('athlete');
  const index = meetHints.length + athleteHints.length > 0 && inBudget() ? await loadMeetIndex(ctx) : [];
  const failedMeets = new Set<string>();
  const hintedMeets = new Set(meetHints.map((h) => h.key));
  if (meetHints.length > 0 && inBudget()) {
    const hinted = [...hintedMeets].sort(compareBytes);
    const known = new Set<string>();
    for (let i = 0; i < hinted.length; i += MEETS_PER_EXISTENCE_CHECK) {
      const found: string[] = await ctx.runQuery(internal.views.meetsWithViews, { meets: hinted.slice(i, i + MEETS_PER_EXISTENCE_CHECK) });
      for (const meet of found) known.add(meet);
    }
    const unlisted = hinted.filter((meet) => !known.has(meet));
    const indexed = new Set(index);
    const add = [...known].filter((meet) => !indexed.has(meet));
    const remove = unlisted.filter((meet) => indexed.has(meet));
    if (add.length + remove.length > 0) await ctx.runMutation(internal.views.patchMeetIndex, { add, remove });
    const covered = new Set<string>();
    for (let i = 0; i < unlisted.length; i += 50) {
      const batch = unlisted.slice(i, i + 50);
      if (await build(`views of ${batch.length} meet(s) with no row or roster`, () => ctx.runMutation(internal.views.deleteMeetViews, { meets: batch }))) {
        batch.forEach((meet) => covered.add(meet));
      }
    }
    for (const meet of hinted) {
      if (!known.has(meet)) continue;
      if (!inBudget()) break;
      if (await build(`meet ${meet}`, () => rebuildMeet(ctx, meet))) covered.add(meet);
      else failedMeets.add(meet);
    }
    const meetNamesSynced = await build('meet name index', () => syncMeetNames(ctx, hinted));
    await done(meetHints.filter((h) => meetNamesSynced && covered.has(h.key)));
  }

  if (athleteHints.length > 0 && inBudget()) {
    const since = new Map<string, string | undefined>();
    for (const hint of athleteHints) since.set(hint.key, since.has(hint.key) ? earliestSince(since.get(hint.key), hint.since) : hint.since);
    const keys = [...since.keys()];
    const listings: RosterListing[] = [];
    for (let i = 0; i < index.length && inBudget(); i += MEETS_PER_KEY_CHECK) {
      listings.push(...(await ctx.runQuery(internal.views.meetsListingAny, { meets: index.slice(i, i + MEETS_PER_KEY_CHECK), keys })));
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
        const ok = await build(`${stats ? 'timelines and stats' : 'timelines'} of ${listing.meet}`, async () => {
          await ctx.runMutation(internal.views.buildMeetTimelines, { meet: listing.meet, changed: listing.keys });
          if (stats) await buildStats(ctx, listing.meet);
        });
        if (!ok) listing.keys.forEach((key) => blocked.add(key));
      }
      await done(athleteHints.filter((h) => !blocked.has(h.key)));
    }
  }

  const tableHints = ofKind('table');
  const referenceHints = [...tableHints.filter((h) => REFERENCE_TABLES.has(h.key)), ...ofKind('adaptive')];
  if (referenceHints.length > 0 && inBudget()) {
    if (await build('reference tables', () => ctx.runMutation(internal.views.buildReferenceTables, {}))) await done(referenceHints);
  }
  const clubHints = tableHints.filter((h) => h.key === 'athletes');
  if (clubHints.length > 0 && inBudget()) {
    if (await build('club list', () => ctx.runAction(internal.views.buildClubs, {}))) await done(clubHints);
  }
  const wsoHints = tableHints.filter((h) => h.key === 'wso_records');
  if (wsoHints.length > 0 && inBudget()) {
    if (await build('WSO records', () => ctx.runMutation(internal.views.buildWso, {}))) await done(wsoHints);
  }

  const nameHints = ofKind('name');
  if (nameHints.length > 0 && inBudget()) {
    const names = [...new Set(nameHints.map((h) => h.key))];
    const ok = await build('search directory', async () => {
      for (const batch of chunks(names, RESULT_NAMES_SYNC_BATCH)) {
        await ctx.runMutation(internal.views.syncResultNames, { names: batch });
      }
      await applyPendingShardChanges(ctx);
    });
    if (ok) await done(nameHints);
  }

  const readKinds = new Set(['nat', 'meet', 'athlete', 'adaptive', 'name']);
  const builtTables = new Set([...REFERENCE_TABLES, 'athletes', 'wso_records']);
  await done(hints.filter((h) => (h.kind === 'table' ? !builtTables.has(h.key) : !readKinds.has(h.kind))));

  if (deferred || kept > 0) await ctx.runMutation(internal.views.queueRefresh, { delayMs: REFRESH_DELAY_MS });
  if (!deferred && failed.length === 0) await ctx.runMutation(internal.views.clearRebuildFailures, {});
  return { hints: hints.length, handled, kept, rebuilt, failed: failed.length, deferred: deferred ? 1 : 0 };
}
