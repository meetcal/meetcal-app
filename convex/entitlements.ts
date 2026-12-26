import { v } from 'convex/values';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import { internal } from './_generated/api';
import { action, httpAction, internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx } from './_generated/server';
import { entitlementIsActive, entitlementSync, isMeetCalToken, SUBSCRIPTION_ENTITLEMENT_ID, isDeletedUser, refreshThrottled, requireSettledRefresh, verificationPending } from './lib/access';
import { attempting, computing, requestSignal, runHandler, thrownError } from './lib/effects';
import { isRecord } from './lib/json';
import { apiError } from './lib/validation';
import { constantTimeEqual } from './lib/webhookSignature';

const REVENUECAT_SUBSCRIBERS_URL = 'https://api.revenuecat.com/v1/subscribers/';
export const REVENUECAT_TIMEOUT_MS = 10_000;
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

class RevenueCatKeyMissing extends Data.TaggedError('RevenueCatKeyMissing')<{ message: string }> {
  override readonly name = 'Error';
}

class RevenueCatRefused extends Data.TaggedError('RevenueCatRefused')<{ message: string }> {
  override readonly name = 'Error';
}

const fetchEntitlement = Effect.fnUntraced(function* (userId: string) {
  const key = process.env.REVENUECAT_SECRET_API_KEY;
  if (!key) return yield* new RevenueCatKeyMissing({ message: 'REVENUECAT_SECRET_API_KEY is not set' });
  const signal = yield* requestSignal(REVENUECAT_TIMEOUT_MS);
  const response = yield* attempting(() =>
    fetch(`${REVENUECAT_SUBSCRIBERS_URL}${encodeURIComponent(userId)}`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal }),
  );
  if (!response.ok) return yield* new RevenueCatRefused({ message: `RevenueCat answered ${response.status} for a subscriber` });
  const body = yield* attempting((): Promise<unknown> => response.json());
  return yield* computing(() => entitlementFromSubscriber(body, Date.now(), process.env.REVENUECAT_COUNT_SANDBOX === 'true'));
}, Effect.scoped);

type EntitlementAnswer = EntitlementState & { settled: boolean };

const NO_ENTITLEMENT: EntitlementAnswer = { active: false, expiresAt: null, productId: null, settled: true };

const claimInBackground = (ctx: Pick<ActionCtx, 'runMutation'>, userId: string) =>
  attempting((): Promise<RefreshClaim> => ctx.runMutation(internal.entitlements.claimRefresh, { userId, background: true }));

const askedAndStored = Effect.fnUntraced(function* (ctx: Pick<ActionCtx, 'runMutation'>, userId: string, claimedAt: number) {
  const askedAt = Date.now();
  const claim = { userId, claimedAt };
  return yield* fetchEntitlement(userId).pipe(
    Effect.flatMap((state) => attempting((): Promise<EntitlementAnswer> => ctx.runMutation(internal.entitlements.store, { ...claim, ...state, syncedAt: askedAt }))),
    Effect.tapError(() => attempting(() => ctx.runMutation(internal.entitlements.releaseRefresh, claim))),
  );
});

const syncEntitlement = Effect.fnUntraced(function* (ctx: Pick<ActionCtx, 'runMutation'>, userId: string, claiming: ReturnType<typeof claimInBackground> = claimInBackground(ctx, userId)) {
  const claim = yield* claiming;
  return claim.claimed ? yield* askedAndStored(ctx, userId, claim.claimedAt) : NO_ENTITLEMENT;
});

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
    claimedAt: v.optional(v.number()),
  },
  handler: async (ctx, { userId, syncedAt, claimedAt, ...state }): Promise<EntitlementAnswer> => {
    if (await isDeletedUser(ctx, userId)) return NO_ENTITLEMENT;
    const [sync, row] = await Promise.all([entitlementSync(ctx, userId), entitlementRow(ctx, userId)]);
    const isLatestClaim = sync?.lastClaimedAt === claimedAt;
    const verification = isLatestClaim ? undefined : sync?.verification;
    const settled = verification === undefined;
    if (row && sync && (sync.syncedAt > syncedAt || (sync.syncedAt === syncedAt && (claimedAt ?? 0) < (sync.syncedClaim ?? 0)))) {
      if (sync.verification !== verification) await ctx.db.patch(sync._id, { verification });
      return { active: row.active, expiresAt: row.expiresAt, productId: row.productId, settled };
    }
    if (sync) await ctx.db.patch(sync._id, { syncedAt, syncedClaim: claimedAt, verification });
    else await ctx.db.insert('entitlement_syncs', { userId, syncedAt, syncedClaim: claimedAt });
    if (!row) await ctx.db.insert('entitlements', { userId, ...state });
    else if (row.active !== state.active || row.expiresAt !== state.expiresAt || row.productId !== state.productId) {
      await ctx.db.patch(row._id, state);
    }
    return { ...state, settled };
  },
});

type RefreshClaim = { claimed: true; claimedAt: number } | { claimed: false; active: boolean };

export const claimRefresh = internalMutation({
  args: { userId: v.string(), now: v.optional(v.number()), background: v.optional(v.boolean()) },
  handler: async (ctx, { userId, now = Date.now(), background }): Promise<RefreshClaim> => {
    if (await isDeletedUser(ctx, userId)) return { claimed: false, active: false };
    const sync = await entitlementSync(ctx, userId);
    if (!background) {
      const row = await entitlementRow(ctx, userId);
      const active = row !== null && entitlementIsActive(row, now);
      if (!active) requireSettledRefresh(sync, now);
      if (refreshThrottled(sync, active, now)) return { claimed: false, active };
    }
    const claimedAt = Math.max(now, (sync?.lastClaimedAt ?? 0) + 1);
    const claim = { lastClaimedAt: claimedAt, refreshRequestedAt: background ? sync?.refreshRequestedAt : now, verification: 'pending' } as const;
    if (sync) await ctx.db.patch(sync._id, claim);
    else await ctx.db.insert('entitlement_syncs', { userId, syncedAt: 0, ...claim });
    return { claimed: true, claimedAt };
  },
});

export const releaseRefresh = internalMutation({
  args: { userId: v.string(), claimedAt: v.number() },
  handler: async (ctx, { userId, claimedAt }) => {
    const sync = await entitlementSync(ctx, userId);
    if (!sync) return;
    const predatesPendingChecks = sync.lastClaimedAt === undefined && sync.refreshRequestedAt === claimedAt;
    if (predatesPendingChecks || (sync.lastClaimedAt === claimedAt && sync.verification === 'pending')) {
      await ctx.db.patch(sync._id, { refreshRequestedAt: undefined, verification: 'failed' });
    }
  },
});

const signedInUser = Effect.fnUntraced(function* (ctx: Pick<ActionCtx, 'auth' | 'runQuery'>) {
  const identity = yield* attempting(() => ctx.auth.getUserIdentity());
  if (!identity) return yield* Effect.fail(apiError(401, 'unauthorized'));
  const userId = identity.subject;
  if (!isMeetCalToken(identity)) return userId;
  const tokenId = identity.tid;
  if (typeof tokenId !== 'string') return yield* Effect.fail(apiError(401, 'unauthorized'));
  const live = yield* attempting(() => ctx.runQuery(internal.apiTokens.isLive, { tokenId, userId }));
  return live ? userId : yield* Effect.fail(apiError(401, 'unauthorized'));
});

export const refreshUser = Effect.fnUntraced(function* (ctx: Pick<ActionCtx, 'runMutation'>, userId: string): Effect.fn.Return<{ active: boolean }, unknown> {
  const claim = yield* attempting(() => ctx.runMutation(internal.entitlements.claimRefresh, { userId }));
  if (!claim.claimed) return { active: claim.active };
  const answer = yield* askedAndStored(ctx, userId, claim.claimedAt);
  const active = entitlementIsActive(answer, Date.now());
  if (!active && !answer.settled) return yield* Effect.fail(verificationPending());
  return { active };
});

const refreshCaller = Effect.fnUntraced(function* (ctx: Pick<ActionCtx, 'auth' | 'runQuery' | 'runMutation'>) {
  return yield* refreshUser(ctx, yield* signedInUser(ctx));
});

export const refresh = action({
  args: {},
  handler: (ctx): Promise<{ active: boolean }> => runHandler(refreshCaller(ctx)),
});

export const sync = internalAction({
  args: { userId: v.string() },
  handler: (ctx, { userId }): Promise<EntitlementAnswer> => runHandler(syncEntitlement(ctx, userId)),
});

const updateNamedUsers = Effect.fnUntraced(function* (ctx: Pick<ActionCtx, 'runMutation'>, request: Request) {
  const expected = process.env.REVENUECAT_WEBHOOK_AUTH;
  if (!expected) {
    console.error('revenuecat webhook: REVENUECAT_WEBHOOK_AUTH is not set');
    return new Response('webhook not configured', { status: 500 });
  }
  if (!constantTimeEqual(request.headers.get('authorization') ?? '', expected)) return new Response('unauthorized', { status: 401 });
  const body = yield* Effect.option(attempting(async (): Promise<unknown> => JSON.parse(await request.text())));
  if (Option.isNone(body)) return new Response('body is not JSON', { status: 400 });
  const claims: { userId: string; claiming: ReturnType<typeof claimInBackground> }[] = [];
  for (const userId of webhookUserIds(body.value)) {
    claims.push({ userId, claiming: Effect.fromResult(yield* Effect.result(claimInBackground(ctx, userId))) });
  }
  let failed = false;
  for (const { userId, claiming } of claims) {
    const answer = yield* Effect.result(syncEntitlement(ctx, userId, claiming));
    if (Result.isSuccess(answer)) continue;
    failed = true;
    console.error('revenuecat webhook: could not update an entitlement', thrownError(answer.failure));
  }
  return failed ? new Response('could not update entitlement', { status: 500 }) : new Response(null, { status: 200 });
});

export const revenuecatWebhook = httpAction((ctx, request) => runHandler(updateNamedUsers(ctx, request)));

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
      const sync = await entitlementSync(ctx, userId);
      if (sync && sync.syncedAt >= since) done.push(userId);
    }
    return done;
  },
});

type BackfillCounts = { synced: number; active: number; failed: number; skipped: number };

type BackfillCtx = Pick<ActionCtx, 'runMutation' | 'runQuery' | 'scheduler'>;

const syncEach = Effect.fnUntraced(function* (ctx: BackfillCtx, userIds: readonly string[], since: number) {
  const done = new Set<string>(yield* attempting(() => ctx.runQuery(internal.entitlements.syncedSince, { userIds: [...userIds], since })));
  const counts: BackfillCounts = { synced: 0, active: 0, failed: 0, skipped: done.size };
  for (const userId of userIds) {
    if (done.has(userId)) continue;
    const answer = yield* Effect.result(syncEntitlement(ctx, userId));
    if (Result.isFailure(answer)) {
      counts.failed++;
      console.error(`entitlements backfill: ${userId}`, thrownError(answer.failure));
      continue;
    }
    counts.synced++;
    if (entitlementIsActive(answer.success, Date.now())) counts.active++;
  }
  return counts;
});

const everyAskFailed = (counts: BackfillCounts) => counts.failed > 0 && counts.synced === 0;

type KnownUsersPage = { table?: KnownUserTable; after?: string; since?: number };

const backfillPage = Effect.fnUntraced(function* (ctx: BackfillCtx, page: KnownUsersPage) {
  const table = page.table ?? 'saved_sessions';
  const since = page.since ?? Date.now();
  const after = page.after ?? '';
  const continueWith = (next: KnownUsersPage) =>
    attempting(() => ctx.scheduler.runAfter(BACKFILL_PAUSE_MS, internal.entitlements.backfillKnownUsers, { ...next, since }));
  const userIds = yield* attempting((): Promise<string[]> => ctx.runQuery(internal.entitlements.knownUserIds, { table, after, limit: BACKFILL_BATCH }));
  const counts = yield* syncEach(ctx, userIds, since);
  const stopped = everyAskFailed(counts);
  console.log(`entitlements backfill: ${table} after ${JSON.stringify(after)}: ${JSON.stringify(counts)}${stopped ? ' (every ask failed: stopped)' : ''}`);
  if (!stopped) {
    const nextTable = knownUserTables[knownUserTables.indexOf(table) + 1];
    if (userIds.length === BACKFILL_BATCH) yield* continueWith({ table, after: userIds[userIds.length - 1] });
    else if (nextTable) yield* continueWith({ table: nextTable });
  }
  return { table, users: userIds.length, stopped, ...counts };
});

export const backfillKnownUsers = internalAction({
  args: { table: v.optional(knownUserTable), after: v.optional(v.string()), since: v.optional(v.number()) },
  handler: (ctx, args): Promise<{ table: KnownUserTable; users: number; stopped: boolean } & BackfillCounts> => runHandler(backfillPage(ctx, args)),
});

const backfillListed = Effect.fnUntraced(function* (ctx: BackfillCtx, userIds: string[], since: number) {
  const batch = userIds.slice(0, BACKFILL_BATCH);
  const rest = userIds.slice(BACKFILL_BATCH);
  const counts = yield* syncEach(ctx, batch, since);
  const stopped = everyAskFailed(counts);
  console.log(`entitlements backfill: ${batch.length} listed users: ${JSON.stringify(counts)}${stopped ? ' (every ask failed: stopped)' : ''}`);
  if (!stopped && rest.length > 0) {
    yield* attempting(() => ctx.scheduler.runAfter(BACKFILL_PAUSE_MS, internal.entitlements.backfillUsers, { userIds: rest, since }));
  }
  return { remaining: stopped ? userIds.length - counts.synced : rest.length, stopped, ...counts };
});

export const backfillUsers = internalAction({
  args: { userIds: v.array(v.string()), since: v.optional(v.number()) },
  handler: (ctx, args): Promise<{ remaining: number; stopped: boolean } & BackfillCounts> =>
    runHandler(backfillListed(ctx, args.userIds, args.since ?? Date.now())),
});
