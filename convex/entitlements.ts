import { v } from 'convex/values';
import { internal } from './_generated/api';
import { action, httpAction, internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx } from './_generated/server';
import { entitlementIsActive, isMeetCalToken, SUBSCRIPTION_ENTITLEMENT_ID } from './lib/access';
import { isRecord } from './lib/json';
import { apiError } from './lib/validation';
import { constantTimeEqual } from './lib/webhookSignature';

const REVENUECAT_SUBSCRIBERS_URL = 'https://api.revenuecat.com/v1/subscribers/';
export const REVENUECAT_TIMEOUT_MS = 10_000;
export const ENTITLEMENT_REFRESH_INTERVAL_MS = 60_000;
export const MAX_WEBHOOK_USER_IDS = 20;
export const MAX_USER_ID_LENGTH = 256;

export type EntitlementState = { active: boolean; expiresAt: number | null; productId: string | null };

function dateMs(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) throw new Error(`RevenueCat ${field} is not a date: ${JSON.stringify(value)}`);
  return ms;
}

function isSandboxPurchase(subscriber: Record<string, unknown>, productId: string | null): boolean {
  if (productId === null) return false;
  const subscription = isRecord(subscriber.subscriptions) ? subscriber.subscriptions[productId] : undefined;
  if (isRecord(subscription)) return subscription.is_sandbox === true;
  const purchases = isRecord(subscriber.non_subscriptions) ? subscriber.non_subscriptions[productId] : undefined;
  return Array.isArray(purchases) && purchases.length > 0 && purchases.every((p) => isRecord(p) && p.is_sandbox === true);
}

const PROMOTIONAL_PREFIX = `rc_promo_${SUBSCRIPTION_ENTITLEMENT_ID}_`;

function promotionalGrant(subscriber: Record<string, unknown>, now: number): EntitlementState | null {
  if (!isRecord(subscriber.subscriptions)) return null;
  let best: EntitlementState | null = null;
  for (const [productId, grant] of Object.entries(subscriber.subscriptions)) {
    if (!productId.startsWith(PROMOTIONAL_PREFIX) || !isRecord(grant) || grant.store !== 'promotional' || grant.is_sandbox === true) continue;
    const expiresAt = dateMs(grant.expires_date, 'expires_date');
    if (expiresAt === null) continue;
    const state = { active: expiresAt > now, expiresAt, productId };
    if (best === null || expiresAt > best.expiresAt!) best = state;
  }
  return best;
}

export function entitlementFromSubscriber(body: unknown, now: number, countSandbox = false): EntitlementState {
  if (!isRecord(body) || !isRecord(body.subscriber)) throw new Error('RevenueCat answer has no subscriber');
  const entitlements = body.subscriber.entitlements;
  if (entitlements !== undefined && !isRecord(entitlements)) throw new Error('RevenueCat entitlements is not an object');
  const entitlement = entitlements?.[SUBSCRIPTION_ENTITLEMENT_ID];
  if (entitlement === undefined) return { active: false, expiresAt: null, productId: null };
  if (!isRecord(entitlement)) throw new Error(`RevenueCat ${SUBSCRIPTION_ENTITLEMENT_ID} is not an object`);
  const productId = typeof entitlement.product_identifier === 'string' ? entitlement.product_identifier : null;
  if (entitlement.expires_date === undefined) throw new Error(`RevenueCat ${SUBSCRIPTION_ENTITLEMENT_ID} has no expires_date`);
  const expires = dateMs(entitlement.expires_date, 'expires_date');
  const grace = dateMs(entitlement.grace_period_expires_date, 'grace_period_expires_date');
  const expiresAt = expires === null ? null : grace === null ? expires : Math.max(expires, grace);
  if (!countSandbox && isSandboxPurchase(body.subscriber, productId)) {
    const promotional = promotionalGrant(body.subscriber, now);
    return promotional?.active ? promotional : { active: false, expiresAt, productId };
  }
  return { active: expiresAt === null || expiresAt > now, expiresAt, productId };
}

export function webhookUserIds(body: unknown): string[] {
  const event = isRecord(body) && isRecord(body.event) ? body.event : null;
  if (!event) return [];
  const listed = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);
  const candidates = [
    ...listed(event.app_user_id),
    ...listed(event.original_app_user_id),
    ...listed(event.aliases),
    ...listed(event.transferred_from),
    ...listed(event.transferred_to),
  ];
  const ids = new Set<string>();
  for (const id of candidates) {
    if (typeof id !== 'string' || id.trim() === '' || id.length > MAX_USER_ID_LENGTH || id.startsWith('$RCAnonymousID:')) continue;
    ids.add(id);
    if (ids.size === MAX_WEBHOOK_USER_IDS) break;
  }
  return [...ids];
}

async function fetchEntitlement(userId: string): Promise<EntitlementState> {
  const key = process.env.REVENUECAT_SECRET_API_KEY;
  if (!key) throw new Error('REVENUECAT_SECRET_API_KEY is not set');
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), REVENUECAT_TIMEOUT_MS);
  try {
    const response = await fetch(`${REVENUECAT_SUBSCRIBERS_URL}${encodeURIComponent(userId)}`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: abort.signal,
    });
    if (!response.ok) throw new Error(`RevenueCat answered ${response.status} for a subscriber`);
    return entitlementFromSubscriber(await response.json(), Date.now(), process.env.REVENUECAT_COUNT_SANDBOX === 'true');
  } finally {
    clearTimeout(timeout);
  }
}

async function syncEntitlement(ctx: Pick<ActionCtx, 'runMutation'>, userId: string): Promise<EntitlementState> {
  const askedAt = Date.now();
  const state = await fetchEntitlement(userId);
  await ctx.runMutation(internal.entitlements.store, { userId, ...state, syncedAt: askedAt });
  return state;
}

const syncRow = (ctx: MutationCtx, userId: string) =>
  ctx.db
    .query('entitlement_syncs')
    .withIndex('by_userId', (q) => q.eq('userId', userId))
    .unique();

const entitlementRow = (ctx: MutationCtx, userId: string) =>
  ctx.db
    .query('entitlements')
    .withIndex('by_userId', (q) => q.eq('userId', userId))
    .unique();

export const store = internalMutation({
  args: {
    userId: v.string(),
    active: v.boolean(),
    expiresAt: v.union(v.number(), v.null()),
    productId: v.union(v.string(), v.null()),
    syncedAt: v.number(),
  },
  handler: async (ctx, { userId, syncedAt, ...state }) => {
    const deleted = await ctx.db
      .query('deleted_users')
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .first();
    if (deleted) return;
    const sync = await syncRow(ctx, userId);
    if (sync && sync.syncedAt > syncedAt) return;
    if (sync) await ctx.db.patch(sync._id, { syncedAt });
    else await ctx.db.insert('entitlement_syncs', { userId, syncedAt });
    const row = await entitlementRow(ctx, userId);
    if (!row) await ctx.db.insert('entitlements', { userId, ...state });
    else if (row.active !== state.active || row.expiresAt !== state.expiresAt || row.productId !== state.productId) {
      await ctx.db.patch(row._id, state);
    }
  },
});

export const claimRefresh = internalMutation({
  args: { userId: v.string(), now: v.number() },
  handler: async (ctx, { userId, now }): Promise<{ claimed: true; claimedAt: number } | { claimed: false; active: boolean }> => {
    const deleted = await ctx.db
      .query('deleted_users')
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .first();
    if (deleted) return { claimed: false, active: false };
    const sync = await syncRow(ctx, userId);
    if (sync?.refreshRequestedAt !== undefined && now - sync.refreshRequestedAt < ENTITLEMENT_REFRESH_INTERVAL_MS) {
      const row = await entitlementRow(ctx, userId);
      return { claimed: false, active: row !== null && entitlementIsActive(row, now) };
    }
    if (sync) await ctx.db.patch(sync._id, { refreshRequestedAt: now });
    else await ctx.db.insert('entitlement_syncs', { userId, syncedAt: 0, refreshRequestedAt: now });
    return { claimed: true, claimedAt: now };
  },
});

export const releaseRefresh = internalMutation({
  args: { userId: v.string(), claimedAt: v.number() },
  handler: async (ctx, { userId, claimedAt }) => {
    const sync = await syncRow(ctx, userId);
    if (sync?.refreshRequestedAt === claimedAt) await ctx.db.patch(sync._id, { refreshRequestedAt: undefined });
  },
});

export const refresh = action({
  args: {},
  handler: async (ctx): Promise<{ active: boolean }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw apiError(401, 'unauthorized');
    if (isMeetCalToken(identity)) {
      const tokenId = identity.tid;
      if (typeof tokenId !== 'string' || !(await ctx.runQuery(internal.apiTokens.isLive, { tokenId, userId: identity.subject }))) {
        throw apiError(401, 'unauthorized');
      }
    }
    const claim = await ctx.runMutation(internal.entitlements.claimRefresh, { userId: identity.subject, now: Date.now() });
    if (!claim.claimed) return { active: claim.active };
    let state: EntitlementState;
    try {
      state = await syncEntitlement(ctx, identity.subject);
    } catch (error) {
      await ctx.runMutation(internal.entitlements.releaseRefresh, { userId: identity.subject, claimedAt: claim.claimedAt });
      throw error;
    }
    return { active: entitlementIsActive(state, Date.now()) };
  },
});

export const sync = internalAction({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => await syncEntitlement(ctx, userId),
});

export const revenuecatWebhook = httpAction(async (ctx, request) => {
  const expected = process.env.REVENUECAT_WEBHOOK_AUTH;
  if (!expected) {
    console.error('revenuecat webhook: REVENUECAT_WEBHOOK_AUTH is not set');
    return new Response('webhook not configured', { status: 500 });
  }
  if (!constantTimeEqual(request.headers.get('authorization') ?? '', expected)) return new Response('unauthorized', { status: 401 });
  let body: unknown;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return new Response('body is not JSON', { status: 400 });
  }
  let failed = false;
  for (const userId of webhookUserIds(body)) {
    try {
      await syncEntitlement(ctx, userId);
    } catch (error) {
      failed = true;
      console.error('revenuecat webhook: could not update an entitlement', error);
    }
  }
  return failed ? new Response('could not update entitlement', { status: 500 }) : new Response(null, { status: 200 });
});

export const BACKFILL_BATCH = 50;
export const BACKFILL_PAUSE_MS = 2_000;
const knownUserTables = ['saved_sessions', 'user_preferences', 'api_tokens'] as const;
type KnownUserTable = (typeof knownUserTables)[number];
const knownUserTable = v.union(v.literal('saved_sessions'), v.literal('user_preferences'), v.literal('api_tokens'));

export const knownUserIds = internalQuery({
  args: { table: knownUserTable, after: v.string(), limit: v.number() },
  handler: async (ctx, { table, after, limit }): Promise<string[]> => {
    const ids: string[] = [];
    let last = after;
    for (let i = 0; i < limit; i++) {
      const lower = last;
      const row = await ctx.db
        .query(table)
        .withIndex('by_userId', (q) => q.gt('userId', lower))
        .first();
      if (!row) break;
      ids.push(row.userId);
      last = row.userId;
    }
    return ids;
  },
});

export const syncedSince = internalQuery({
  args: { userIds: v.array(v.string()), since: v.number() },
  handler: async (ctx, { userIds, since }): Promise<string[]> => {
    const done: string[] = [];
    for (const userId of userIds) {
      const sync = await ctx.db
        .query('entitlement_syncs')
        .withIndex('by_userId', (q) => q.eq('userId', userId))
        .unique();
      if (sync && sync.syncedAt >= since) done.push(userId);
    }
    return done;
  },
});

type BackfillCounts = { synced: number; active: number; failed: number; skipped: number };

async function syncEach(ctx: Pick<ActionCtx, 'runMutation' | 'runQuery'>, userIds: readonly string[], since: number): Promise<BackfillCounts> {
  const done = new Set<string>(await ctx.runQuery(internal.entitlements.syncedSince, { userIds: [...userIds], since }));
  const counts: BackfillCounts = { synced: 0, active: 0, failed: 0, skipped: done.size };
  for (const userId of userIds) {
    if (done.has(userId)) continue;
    try {
      const state = await syncEntitlement(ctx, userId);
      counts.synced++;
      if (entitlementIsActive(state, Date.now())) counts.active++;
    } catch (error) {
      counts.failed++;
      console.error(`entitlements backfill: ${userId}`, error);
    }
  }
  return counts;
}

const everyAskFailed = (counts: BackfillCounts) => counts.failed > 0 && counts.synced === 0;

export const backfillKnownUsers = internalAction({
  args: { table: v.optional(knownUserTable), after: v.optional(v.string()), since: v.optional(v.number()) },
  handler: async (ctx, args): Promise<{ table: KnownUserTable; users: number; stopped: boolean } & BackfillCounts> => {
    const table: KnownUserTable = args.table ?? 'saved_sessions';
    const since = args.since ?? Date.now();
    const userIds: string[] = await ctx.runQuery(internal.entitlements.knownUserIds, { table, after: args.after ?? '', limit: BACKFILL_BATCH });
    const counts = await syncEach(ctx, userIds, since);
    const stopped = everyAskFailed(counts);
    console.log(`entitlements backfill: ${table} after ${JSON.stringify(args.after ?? '')}: ${JSON.stringify(counts)}${stopped ? ' (every ask failed: stopped)' : ''}`);
    if (!stopped) {
      const next = knownUserTables[knownUserTables.indexOf(table) + 1];
      if (userIds.length === BACKFILL_BATCH) {
        await ctx.scheduler.runAfter(BACKFILL_PAUSE_MS, internal.entitlements.backfillKnownUsers, { table, after: userIds[userIds.length - 1], since });
      } else if (next) {
        await ctx.scheduler.runAfter(BACKFILL_PAUSE_MS, internal.entitlements.backfillKnownUsers, { table: next, since });
      }
    }
    return { table, users: userIds.length, stopped, ...counts };
  },
});

export const backfillUsers = internalAction({
  args: { userIds: v.array(v.string()), since: v.optional(v.number()) },
  handler: async (ctx, args): Promise<{ remaining: number; stopped: boolean } & BackfillCounts> => {
    const since = args.since ?? Date.now();
    const batch = args.userIds.slice(0, BACKFILL_BATCH);
    const rest = args.userIds.slice(BACKFILL_BATCH);
    const counts = await syncEach(ctx, batch, since);
    const stopped = everyAskFailed(counts);
    console.log(`entitlements backfill: ${batch.length} listed users: ${JSON.stringify(counts)}${stopped ? ' (every ask failed: stopped)' : ''}`);
    if (!stopped && rest.length > 0) await ctx.scheduler.runAfter(BACKFILL_PAUSE_MS, internal.entitlements.backfillUsers, { userIds: rest, since });
    return { remaining: stopped ? args.userIds.length - counts.synced : rest.length, stopped, ...counts };
  },
});
