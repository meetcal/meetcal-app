import { ConvexError } from 'convex/values';
import { getFunctionName } from 'convex/server';
import {
  backfillKnownUsers,
  backfillUsers,
  BACKFILL_BATCH,
  BACKFILL_PAUSE_MS,
  claimRefresh,
  releaseRefresh,
  knownUserIds,
  syncedSince,
  entitlementFromSubscriber,
  MAX_WEBHOOK_USER_IDS,
  refresh,
  REVENUECAT_TIMEOUT_MS,
  revenuecatWebhook,
  store,
  sync,
  webhookUserIds,
} from '../convex/entitlements';
import { isLive } from '../convex/apiTokens';
import { pass } from '../convex/accessPass';
import { ENTITLEMENT_REFRESH_INTERVAL_MS, INACTIVE_REFRESH_INTERVAL_MS } from '../convex/lib/access';
import { statusOf } from './support/errors';
import { clerk } from './support/identity';
import { fakeMutationCtx, handlerOf } from './support/fakeDb';
import { itemAt } from '../convex/lib/json';

const NOW = Date.UTC(2026, 9, 13, 12);
const A = 'user_a';
const iso = (ms: number) => new Date(ms).toISOString();
const subscriber = (entitlements: Record<string, unknown>) => ({ request_date: iso(NOW), subscriber: { entitlements } });

describe("RevenueCat's subscriber answer", () => {
  it('reads a lifetime purchase as active with no expiry', () => {
    expect(entitlementFromSubscriber(subscriber({ Subscriptions: { expires_date: null, product_identifier: 'meetcal_lifetime' } }), NOW)).toEqual({
      active: true,
      expiresAt: null,
      productId: 'meetcal_lifetime',
    });
  });

  it('reads a subscription as active until it expires, through a grace period', () => {
    const live = { expires_date: iso(NOW + 1000), product_identifier: 'quarterly' };
    expect(entitlementFromSubscriber(subscriber({ Subscriptions: live }), NOW)).toEqual({ active: true, expiresAt: NOW + 1000, productId: 'quarterly' });
    const lapsed = { expires_date: iso(NOW - 1000), product_identifier: 'quarterly' };
    expect(entitlementFromSubscriber(subscriber({ Subscriptions: lapsed }), NOW)).toMatchObject({ active: false, expiresAt: NOW - 1000 });
    const grace = { ...lapsed, grace_period_expires_date: iso(NOW + 5000) };
    expect(entitlementFromSubscriber(subscriber({ Subscriptions: grace }), NOW)).toMatchObject({ active: true, expiresAt: NOW + 5000 });
  });

  it('reads a sandbox purchase as inactive unless sandbox purchases count (dev)', () => {
    const lifetime = { expires_date: null, product_identifier: 'lifetime' };
    const testflight = { ...subscriber({ Subscriptions: lifetime }), subscriber: { entitlements: { Subscriptions: lifetime }, non_subscriptions: { lifetime: [{ is_sandbox: true }] } } };
    expect(entitlementFromSubscriber(testflight, NOW)).toEqual({ active: false, expiresAt: null, productId: 'lifetime' });
    expect(entitlementFromSubscriber(testflight, NOW, true)).toMatchObject({ active: true });
    const paidOnce = { subscriber: { entitlements: { Subscriptions: lifetime }, non_subscriptions: { lifetime: [{ is_sandbox: true }, { is_sandbox: false }] } } };
    expect(entitlementFromSubscriber(paidOnce, NOW)).toMatchObject({ active: true });
    const quarterly = { expires_date: iso(NOW + 1000), product_identifier: 'quarterly' };
    const sandboxSub = { subscriber: { entitlements: { Subscriptions: quarterly }, subscriptions: { quarterly: { is_sandbox: true } } } };
    expect(entitlementFromSubscriber(sandboxSub, NOW)).toMatchObject({ active: false, expiresAt: NOW + 1000 });
    const realSub = { subscriber: { entitlements: { Subscriptions: quarterly }, subscriptions: { quarterly: { is_sandbox: false } } } };
    expect(entitlementFromSubscriber(realSub, NOW)).toMatchObject({ active: true });
  });

  it('counts a promotional grant that a sandbox purchase hides from the entitlement', () => {
    const lifetime = { expires_date: null, product_identifier: 'lifetime_meetcal_pro' };
    const answer = (subscriptions: Record<string, unknown>) => ({
      subscriber: { entitlements: { Subscriptions: lifetime }, non_subscriptions: { lifetime_meetcal_pro: [{ is_sandbox: true }] }, subscriptions },
    });
    const promo = (expires: number | null, extra: Record<string, unknown> = {}) => ({
      expires_date: expires === null ? null : iso(expires),
      is_sandbox: false,
      store: 'promotional',
      ...extra,
    });
    const forever = NOW + 200 * 365 * 86_400_000;
    expect(entitlementFromSubscriber(answer({ rc_promo_Subscriptions_lifetime: promo(forever) }), NOW)).toEqual({
      active: true,
      expiresAt: forever,
      productId: 'rc_promo_Subscriptions_lifetime',
    });
    const both = answer({ rc_promo_Subscriptions_monthly: promo(NOW + 1000), rc_promo_Subscriptions_lifetime: promo(forever) });
    expect(entitlementFromSubscriber(both, NOW).productId).toBe('rc_promo_Subscriptions_lifetime');
    const sandboxOnly = { active: false, expiresAt: null, productId: 'lifetime_meetcal_pro' };
    expect(entitlementFromSubscriber(answer({ rc_promo_Subscriptions_monthly: promo(NOW - 1000) }), NOW)).toEqual(sandboxOnly);
    expect(entitlementFromSubscriber(answer({ rc_promo_Subscriptions_lifetime: promo(forever, { is_sandbox: true }) }), NOW)).toEqual(sandboxOnly);
    expect(entitlementFromSubscriber(answer({ rc_promo_Other_lifetime: promo(forever) }), NOW)).toEqual(sandboxOnly);
    expect(entitlementFromSubscriber(answer({ quarterly: promo(forever) }), NOW)).toEqual(sandboxOnly);
    expect(entitlementFromSubscriber(answer({ rc_promo_Subscriptions_lifetime: promo(forever, { store: 'app_store' }) }), NOW)).toEqual(sandboxOnly);
    expect(entitlementFromSubscriber(answer({ rc_promo_Subscriptions_lifetime: promo(null) }), NOW)).toEqual(sandboxOnly);
    const quarterly = { expires_date: iso(NOW + 1000), product_identifier: 'quarterly' };
    const sandboxSub = {
      subscriber: { entitlements: { Subscriptions: quarterly }, subscriptions: { quarterly: { is_sandbox: true }, rc_promo_Subscriptions_lifetime: promo(forever) } },
    };
    expect(entitlementFromSubscriber(sandboxSub, NOW)).toMatchObject({ active: true, productId: 'rc_promo_Subscriptions_lifetime' });
    expect(() => entitlementFromSubscriber(answer({ rc_promo_Subscriptions_lifetime: promo(forever, { expires_date: 'soon' }) }), NOW)).toThrow('not a date');
  });

  it('reads no entitlement, or only other ones, as inactive', () => {
    expect(entitlementFromSubscriber(subscriber({}), NOW)).toEqual({ active: false, expiresAt: null, productId: null });
    expect(entitlementFromSubscriber({ subscriber: {} }, NOW)).toEqual({ active: false, expiresAt: null, productId: null });
    expect(entitlementFromSubscriber(subscriber({ Other: { expires_date: null } }), NOW)).toMatchObject({ active: false });
  });

  it('refuses an answer it cannot read rather than storing a guess', () => {
    expect(() => entitlementFromSubscriber(null, NOW)).toThrow('no subscriber');
    expect(() => entitlementFromSubscriber({ subscriber: { entitlements: [] } }, NOW)).toThrow('not an object');
    expect(() => entitlementFromSubscriber(subscriber({ Subscriptions: 'yes' }), NOW)).toThrow('not an object');
    expect(() => entitlementFromSubscriber(subscriber({ Subscriptions: { expires_date: 'soon' } }), NOW)).toThrow('not a date');
    expect(() => entitlementFromSubscriber(subscriber({ Subscriptions: { product_identifier: 'quarterly' } }), NOW)).toThrow('no expires_date');
  });
});

describe("a webhook event's users", () => {
  it('names every id an event is about, once, without anonymous ones', () => {
    const event = {
      event: {
        type: 'TRANSFER',
        app_user_id: A,
        original_app_user_id: A,
        aliases: [A, '$RCAnonymousID:abc'],
        transferred_from: ['user_b'],
        transferred_to: ['user_c', ''],
      },
    };
    expect(webhookUserIds(event)).toEqual([A, 'user_b', 'user_c']);
  });

  it('names nobody for a malformed event, and at most a bounded number', () => {
    expect(webhookUserIds(null)).toEqual([]);
    expect(webhookUserIds({ event: 'x' })).toEqual([]);
    expect(webhookUserIds({ event: { app_user_id: 'x'.repeat(300) } })).toEqual([]);
    const many = Array.from({ length: MAX_WEBHOOK_USER_IDS + 5 }, (_, i) => `user_${i}`);
    expect(webhookUserIds({ event: { aliases: many } })).toHaveLength(MAX_WEBHOOK_USER_IDS);
  });
});

describe('the stored entitlement', () => {
  const put = handlerOf<Record<string, unknown>, void>(store);
  const state = { active: true, expiresAt: null, productId: 'lifetime' };

  it('keeps one row per user, updated in place, and when RevenueCat was asked apart from it', async () => {
    const db = fakeMutationCtx();
    await put(db.ctx, { userId: A, ...state, syncedAt: NOW });
    await put(db.ctx, { userId: A, ...state, active: false, syncedAt: NOW + 1 });
    expect(db.rows('entitlements')).toEqual([{ userId: A, ...state, active: false }]);
    expect(db.rows('entitlement_syncs')).toEqual([{ userId: A, syncedAt: NOW + 1 }]);
  });

  it('leaves the row premium queries read untouched when nothing changed, so their caches stay', async () => {
    const db = fakeMutationCtx();
    await put(db.ctx, { userId: A, ...state, syncedAt: NOW });
    const patch = jest.spyOn(db.ctx.db, 'patch');
    await put(db.ctx, { userId: A, ...state, syncedAt: NOW + 1 });
    const claim = handlerOf<{ userId: string; now: number }, Record<string, unknown>>(claimRefresh);
    await claim(db.ctx, { userId: A, now: NOW + 2 });
    const entitlementId = itemAt(db.docs('entitlements'), 0)._id;
    expect(patch.mock.calls.map(([id]) => id)).not.toContain(entitlementId);
  });

  it("is not stored for a deleted account, nor refreshed for one", async () => {
    const db = fakeMutationCtx({ deleted_users: [{ userId: A, deletedAt: 1 }] });
    await put(db.ctx, { userId: A, ...state, syncedAt: NOW });
    const claim = handlerOf<{ userId: string; now: number }, Record<string, unknown>>(claimRefresh);
    expect(await claim(db.ctx, { userId: A, now: NOW })).toEqual({ claimed: false, active: false });
    expect(db.rows('entitlements')).toEqual([]);
    expect(db.rows('entitlement_syncs')).toEqual([]);
  });

  it('keeps a newer answer over one RevenueCat was asked for earlier that arrives late', async () => {
    const db = fakeMutationCtx();
    await put(db.ctx, { userId: A, ...state, active: false, syncedAt: NOW + 10 });
    await put(db.ctx, { userId: A, ...state, active: true, syncedAt: NOW });
    expect(db.rows('entitlements')).toEqual([expect.objectContaining({ active: false })]);
    expect(db.rows('entitlement_syncs')).toEqual([{ userId: A, syncedAt: NOW + 10 }]);
  });

  it('gives back only the latest claim: a failure that lands late leaves a newer claim throttled (#568)', async () => {
    const claim = handlerOf<{ userId: string; now: number }, Record<string, unknown>>(claimRefresh);
    const release = handlerOf<{ userId: string; claimedAt: number }, unknown>(releaseRefresh);
    const db = fakeMutationCtx();
    await claim(db.ctx, { userId: A, now: NOW });
    const later = NOW + ENTITLEMENT_REFRESH_INTERVAL_MS;
    await claim(db.ctx, { userId: A, now: later });
    await release(db.ctx, { userId: A, claimedAt: NOW });
    expect(await statusOf(claim(db.ctx, { userId: A, now: later + 1 }))).toBe(503);
    await release(db.ctx, { userId: A, claimedAt: later });
    expect(await claim(db.ctx, { userId: A, now: later + 1 })).toEqual({ claimed: true, claimedAt: later + 1 });
  });

  it('gives back a failed check that was claimed before checks could be pending', async () => {
    const claim = handlerOf<{ userId: string; now: number }, Record<string, unknown>>(claimRefresh);
    const release = handlerOf<{ userId: string; claimedAt: number }, unknown>(releaseRefresh);
    const db = fakeMutationCtx({ entitlement_syncs: [{ userId: A, syncedAt: 0, refreshRequestedAt: NOW }] });
    await release(db.ctx, { userId: A, claimedAt: NOW - 1 });
    expect(await claim(db.ctx, { userId: A, now: NOW + 1 })).toEqual({ claimed: false, active: false });
    await release(db.ctx, { userId: A, claimedAt: NOW });
    expect(await claim(db.ctx, { userId: A, now: NOW + 1 })).toEqual({ claimed: true, claimedAt: NOW + 1 });
  });

  it('lets a refresh reach RevenueCat at most once an interval per user', async () => {
    const claim = handlerOf<{ userId: string; now: number }, Record<string, unknown>>(claimRefresh);
    const db = fakeMutationCtx();
    expect(await claim(db.ctx, { userId: A, now: NOW })).toEqual({ claimed: true, claimedAt: NOW });
    expect(await statusOf(claim(db.ctx, { userId: A, now: NOW + 1 }))).toBe(503);
    expect(await claim(db.ctx, { userId: 'user_b', now: NOW + 1 })).toEqual({ claimed: true, claimedAt: NOW + 1 });
    expect(await claim(db.ctx, { userId: A, now: NOW + ENTITLEMENT_REFRESH_INTERVAL_MS })).toEqual({ claimed: true, claimedAt: NOW + ENTITLEMENT_REFRESH_INTERVAL_MS });
    expect(db.rows('entitlements')).toEqual([]);
  });
});

describe('RevenueCat calls', () => {
  const handlers: Record<string, unknown> = { 'entitlements:store': store, 'entitlements:claimRefresh': claimRefresh, 'entitlements:releaseRefresh': releaseRefresh, 'apiTokens:isLive': isLive };
  let previous: Record<string, string | undefined>;
  let fetchMock: jest.Mock;
  const originalFetch = global.fetch;

  function actionCtx(db: ReturnType<typeof fakeMutationCtx>, identity: Record<string, unknown> | null = null) {
    return {
      auth: { getUserIdentity: async () => identity },
      runMutation: async (ref: unknown, args: unknown) => handlerOf(handlers[getFunctionName(ref as never)])(db.ctx, args),
      runQuery: async (ref: unknown, args: unknown) => handlerOf(handlers[getFunctionName(ref as never)])(db.ctx, args),
    };
  }

  const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  const request = (authorization: string | null, body: string) => ({
    headers: { get: (name: string) => (name.toLowerCase() === 'authorization' ? authorization : null) },
    text: async () => body,
  });
  const webhook = (ctx: unknown, req: unknown) => handlerOf<unknown, Response>(revenuecatWebhook)(ctx, req);

  beforeEach(() => {
    previous = { key: process.env.REVENUECAT_SECRET_API_KEY, auth: process.env.REVENUECAT_WEBHOOK_AUTH, site: process.env.CONVEX_SITE_URL };
    process.env.REVENUECAT_SECRET_API_KEY = 'sk_test';
    process.env.REVENUECAT_WEBHOOK_AUTH = 'Bearer hook-secret';
    process.env.CONVEX_SITE_URL = 'https://example.convex.site';
    fetchMock = jest.fn(async () => answer(200, subscriber({ Subscriptions: { expires_date: null, product_identifier: 'lifetime' } })));
    global.fetch = fetchMock as never;
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    const restore = (name: string, value: string | undefined) => (value === undefined ? delete process.env[name] : (process.env[name] = value));
    restore('REVENUECAT_SECRET_API_KEY', previous.key);
    restore('REVENUECAT_WEBHOOK_AUTH', previous.auth);
    restore('CONVEX_SITE_URL', previous.site);
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('webhook: refuses a wrong or missing Authorization header without calling RevenueCat', async () => {
    const db = fakeMutationCtx();
    expect((await webhook(actionCtx(db), request('Bearer wrong', '{}'))).status).toBe(401);
    expect((await webhook(actionCtx(db), request(null, '{}'))).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('webhook: answers 500 when not configured, so RevenueCat retries once it is', async () => {
    delete process.env.REVENUECAT_WEBHOOK_AUTH;
    expect((await webhook(actionCtx(fakeMutationCtx()), request('Bearer hook-secret', '{}'))).status).toBe(500);
  });

  it("webhook: stores each named user's state as RevenueCat reports it now", async () => {
    const db = fakeMutationCtx();
    const body = JSON.stringify({ event: { type: 'INITIAL_PURCHASE', app_user_id: A, aliases: ['$RCAnonymousID:x'] } });
    expect((await webhook(actionCtx(db), request('Bearer hook-secret', body))).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`https://api.revenuecat.com/v1/subscribers/${A}`);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer sk_test');
    expect(db.rows('entitlements')).toEqual([expect.objectContaining({ userId: A, active: true, expiresAt: null })]);
  });

  it('webhook: answers 500 when RevenueCat fails, so the event is retried; 400 for a body that is not JSON', async () => {
    fetchMock.mockImplementation(async () => answer(503, {}));
    const db = fakeMutationCtx();
    const body = JSON.stringify({ event: { app_user_id: A } });
    expect((await webhook(actionCtx(db), request('Bearer hook-secret', body))).status).toBe(500);
    expect(db.rows('entitlements')).toEqual([]);
    expect((await webhook(actionCtx(db), request('Bearer hook-secret', 'nope'))).status).toBe(400);
  });

  it('webhook: one user RevenueCat cannot answer for does not hold back the others the event names', async () => {
    fetchMock.mockImplementationOnce(async () => answer(200, subscriber({ Subscriptions: { product_identifier: 'quarterly' } })));
    const db = fakeMutationCtx();
    const body = JSON.stringify({ event: { type: 'TRANSFER', transferred_from: [A], transferred_to: ['user_b'] } });
    expect((await webhook(actionCtx(db), request('Bearer hook-secret', body))).status).toBe(500);
    expect(db.rows('entitlements')).toEqual([expect.objectContaining({ userId: 'user_b', active: true })]);
  });

  it('refresh: needs a signed-in caller, and re-checks only their own subscription, also for the CLI while its token lives', async () => {
    const status = (error: unknown) => (error instanceof ConvexError ? (error.data as { status: number }).status : error);
    expect(await handlerOf(refresh)(actionCtx(fakeMutationCtx(), null), {}).catch(status)).toBe(401);
    const cli = { subject: A, issuer: 'https://example.convex.site', tid: 't1' };
    expect(await handlerOf(refresh)(actionCtx(fakeMutationCtx(), cli), {}).catch(status)).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
    const db = fakeMutationCtx({ api_tokens: [{ tokenId: 't1', userId: A, client: 'cli', createdAt: 1, expiresAt: 1e15 }] });
    expect(await handlerOf(refresh)(actionCtx(db, cli), {})).toEqual({ active: true });
    expect(fetchMock.mock.calls[0][0]).toBe(`https://api.revenuecat.com/v1/subscribers/${A}`);
  });

  it.each(['purchase', 'restore'])('keeps a concurrent sign-in pending during %s, then serves the first retry', async (kind) => {
    const db = fakeMutationCtx({
      access_passes: [{ current: 'today', previous: 'yesterday', rotatedAt: NOW }],
      entitlements: kind === 'restore' ? [{ userId: A, active: false, expiresAt: null, productId: null }] : [],
    });
    const ctx = actionCtx(db, clerk(A));
    const run = () => handlerOf(refresh)(ctx, {});
    const getPass = (user: string) => handlerOf(pass)({ ...db.ctx, ...actionCtx(db, clerk(user)) }, {});
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<void>();
    fetchMock.mockImplementationOnce(async () => {
      started.resolve();
      await pending.promise;
      return answer(200, subscriber({ Subscriptions: { expires_date: null, product_identifier: 'lifetime' } }));
    });
    const first = run();
    await started.promise;
    const concurrent = await statusOf(run());
    const during = await statusOf(getPass(A));
    pending.resolve();
    expect(await first).toEqual({ active: true });
    expect([concurrent, during]).toEqual([503, 503]);
    expect(await getPass(A)).toMatchObject({ pass: 'today' });
    expect(await run()).toEqual({ active: true });
    expect(await statusOf(getPass('user_b'))).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('keeps the newer webhook decision (%s) for two requests in the same millisecond', async (active) => {
    const db = fakeMutationCtx({ access_passes: [{ current: 'today', previous: null, rotatedAt: NOW }] });
    const ctx = actionCtx(db, clerk(A));
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    const paid = subscriber({ Subscriptions: { expires_date: null, product_identifier: 'lifetime' } });
    fetchMock.mockImplementationOnce(async () => {
      fetchMock.mockResolvedValueOnce(answer(200, active ? paid : subscriber({})));
      const body = JSON.stringify({ event: { type: 'INITIAL_PURCHASE', app_user_id: A } });
      expect((await webhook(ctx, request('Bearer hook-secret', body))).status).toBe(200);
      return answer(200, active ? subscriber({}) : paid);
    });
    expect(await handlerOf(refresh)(ctx, {})).toEqual({ active });
    const result = handlerOf(pass)({ ...db.ctx, ...ctx }, {});
    if (active) expect(await result).toMatchObject({ pass: 'today' });
    else expect(await statusOf(result)).toBe(403);
  });

  const lifetime = subscriber({ Subscriptions: { expires_date: null, product_identifier: 'lifetime' } });
  const activeRow = { userId: A, active: true, expiresAt: null, productId: 'lifetime' };
  const event = (...ids: string[]) => request('Bearer hook-secret', JSON.stringify({ event: { app_user_id: ids[0], aliases: ids.slice(1) } }));
  const passFor = (db: ReturnType<typeof fakeMutationCtx>, user: string) => handlerOf(pass)({ ...db.ctx, ...actionCtx(db, clerk(user)) }, {});
  const withPasses = { access_passes: [{ current: 'today', previous: null, rotatedAt: NOW }] };

  it.each(['webhook', 'refresh'])('stores a refund a held %s confirmed even though a newer check failed', async (asker) => {
    const db = fakeMutationCtx({ ...withPasses, entitlements: [activeRow], entitlement_syncs: [{ userId: A, syncedAt: 1 }] });
    const ctx = actionCtx(db, clerk(A));
    fetchMock.mockImplementationOnce(async () => {
      fetchMock.mockResolvedValueOnce(answer(503, {}));
      expect((await webhook(ctx, event(A))).status).toBe(500);
      return answer(200, subscriber({}));
    });
    if (asker === 'webhook') expect((await webhook(ctx, event(A))).status).toBe(200);
    else expect(await statusOf(handlerOf(refresh)(ctx, {}))).toBe(503);
    expect(db.rows('entitlements')).toEqual([expect.objectContaining({ active: false })]);
    expect(await statusOf(passFor(db, A))).toBe(403);
    expect(await handlerOf(refresh)(ctx, {})).toEqual({ active: true });
    expect(await passFor(db, A)).toMatchObject({ pass: 'today' });
  });

  it('keeps a newer check pending when an older one finds no subscription', async () => {
    const db = fakeMutationCtx(withPasses);
    const ctx = actionCtx(db, clerk(A));
    const newerAsked = Promise.withResolvers<void>();
    const newerAnswer = Promise.withResolvers<void>();
    let newer!: Promise<Response>;
    fetchMock.mockImplementationOnce(async () => {
      fetchMock.mockImplementationOnce(async () => {
        newerAsked.resolve();
        await newerAnswer.promise;
        return answer(200, lifetime);
      });
      newer = webhook(ctx, event(A));
      await newerAsked.promise;
      return answer(200, subscriber({}));
    });
    expect(await statusOf(handlerOf(refresh)(ctx, {}))).toBe(503);
    expect(await statusOf(passFor(db, A))).toBe(503);
    newerAnswer.resolve();
    expect((await newer).status).toBe(200);
    expect(await passFor(db, A)).toMatchObject({ pass: 'today' });
  });

  it('asks again about a purchase made seconds after a confirmed negative, without waiting for its webhook', async () => {
    const db = fakeMutationCtx(withPasses);
    const run = () => handlerOf(refresh)(actionCtx(db, clerk(A)), {});
    const clock = jest.spyOn(Date, 'now').mockReturnValue(NOW);
    fetchMock.mockResolvedValueOnce(answer(200, subscriber({})));
    expect(await run()).toEqual({ active: false });
    clock.mockReturnValue(NOW + INACTIVE_REFRESH_INTERVAL_MS - 1);
    expect(await run()).toEqual({ active: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(NOW + INACTIVE_REFRESH_INTERVAL_MS);
    expect(await run()).toEqual({ active: true });
    expect(await passFor(db, A)).toMatchObject({ pass: 'today' });
  });

  it('keeps the later claim of two answers asked for in the same millisecond, whichever lands last', async () => {
    const put = handlerOf<Record<string, unknown>, unknown>(store);
    const refund = { userId: A, active: false, expiresAt: null, productId: null, syncedAt: NOW, claimedAt: 2 };
    for (const arrivals of [[{ ...activeRow, syncedAt: NOW, claimedAt: 1 }, refund], [refund, { ...activeRow, syncedAt: NOW, claimedAt: 1 }]]) {
      const db = fakeMutationCtx({ entitlements: [activeRow], entitlement_syncs: [{ userId: A, syncedAt: 1, lastClaimedAt: 3, verification: 'failed' }] });
      for (const arrival of arrivals) await put(db.ctx, arrival);
      expect(db.rows('entitlements')).toEqual([expect.objectContaining({ active: false })]);
    }
  });

  it('leaves a newer check pending when an action from before claims existed stores its answer', async () => {
    const db = fakeMutationCtx({ entitlement_syncs: [{ userId: A, syncedAt: 0, lastClaimedAt: 2, verification: 'pending' }] });
    const answered = await handlerOf<Record<string, unknown>, unknown>(store)(db.ctx, { userId: A, active: false, expiresAt: null, productId: null, syncedAt: 1 });
    expect(answered).toMatchObject({ settled: false });
    expect(db.rows('entitlement_syncs')).toEqual([expect.objectContaining({ verification: 'pending' })]);
  });

  it('settles the latest check when an answer asked for after it is already stored', async () => {
    const put = handlerOf<Record<string, unknown>, unknown>(store);
    const db = fakeMutationCtx({ entitlement_syncs: [{ userId: A, syncedAt: 0, lastClaimedAt: 2, verification: 'pending' }] });
    const inactive = { userId: A, active: false, expiresAt: null, productId: null };
    expect(await put(db.ctx, { ...inactive, syncedAt: 20, claimedAt: 1 })).toMatchObject({ settled: false });
    expect(await put(db.ctx, { ...inactive, active: true, syncedAt: 10, claimedAt: 2 })).toMatchObject({ active: false, settled: true });
    expect(db.rows('entitlement_syncs')).toEqual([{ userId: A, syncedAt: 20, lastClaimedAt: 2, syncedClaim: 1 }]);
  });

  it('webhook: holds every account a transfer names as pending while the first is asked about', async () => {
    const db = fakeMutationCtx(withPasses);
    const ctx = actionCtx(db, clerk('user_b'));
    fetchMock.mockImplementationOnce(async () => {
      expect(await statusOf(passFor(db, 'user_b'))).toBe(503);
      expect(await statusOf(handlerOf(refresh)(ctx, {}))).toBe(503);
      return answer(200, subscriber({}));
    });
    expect((await webhook(ctx, event(A, 'user_b'))).status).toBe(200);
    expect(await passFor(db, 'user_b')).toMatchObject({ pass: 'today' });
    expect(await statusOf(passFor(db, A))).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('webhook: one account it cannot claim does not hold back the others', async () => {
    const db = fakeMutationCtx();
    const ctx = actionCtx(db);
    const runMutation = async (ref: unknown, args: unknown) =>
      (args as { userId: string }).userId === A ? Promise.reject(new Error('conflict')) : ctx.runMutation(ref, args);
    expect((await webhook({ ...ctx, runMutation }, event(A, 'user_b'))).status).toBe(500);
    expect(db.rows('entitlements')).toEqual([expect.objectContaining({ userId: 'user_b', active: true })]);
  });

  it('returns a confirmed negative through the throttle until a delayed webhook updates it', async () => {
    const db = fakeMutationCtx({ access_passes: [{ current: 'today', previous: null, rotatedAt: NOW }] });
    const ctx = actionCtx(db, clerk(A));
    const run = () => handlerOf(refresh)(ctx, {});
    fetchMock.mockResolvedValueOnce(answer(200, subscriber({})));
    expect(await run()).toEqual({ active: false });
    expect(await run()).toEqual({ active: false });
    expect(await statusOf(handlerOf(pass)({ ...db.ctx, ...ctx }, {}))).toBe(403);
    const body = JSON.stringify({ event: { type: 'INITIAL_PURCHASE', app_user_id: A } });
    fetchMock.mockImplementationOnce(async () => {
      expect(await statusOf(run())).toBe(503);
      expect(await statusOf(handlerOf(pass)({ ...db.ctx, ...ctx }, {}))).toBe(503);
      return answer(200, subscriber({ Subscriptions: { expires_date: null, product_identifier: 'lifetime' } }));
    });
    expect((await webhook(ctx, request('Bearer hook-secret', body))).status).toBe(200);
    expect(await handlerOf(pass)({ ...db.ctx, ...ctx }, {})).toMatchObject({ pass: 'today' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('refresh: a failed RevenueCat call does not throttle the next one (#568)', async () => {
    const db = fakeMutationCtx();
    const run = () => handlerOf(refresh)(actionCtx(db, { subject: A, issuer: 'https://clerk.example.com' }), {});
    fetchMock.mockImplementationOnce(async () => answer(503, {}));
    await expect(run()).rejects.toThrow('RevenueCat answered 503');
    expect(await run()).toEqual({ active: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('webhook: asks about the next user after one it cannot update, and logs what failed', async () => {
    const reset = new Error('socket hang up');
    fetchMock.mockImplementationOnce(async () => Promise.reject(reset));
    const body = JSON.stringify({ event: { app_user_id: A, aliases: ['user_b'] } });
    expect((await webhook(actionCtx(fakeMutationCtx()), request('Bearer hook-secret', body))).status).toBe(500);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(jest.mocked(console.error).mock.calls[0]?.[1]).toBe(reset);
  });

  it('gives up on an answer whose body never arrives, and cancels the request', async () => {
    jest.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      fetchMock.mockImplementationOnce(async (_url: string, init: { signal: AbortSignal }) => {
        signal = init.signal;
        const aborted = new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('cancelled'))));
        return { ok: true, status: 200, json: () => aborted };
      });
      const settled = handlerOf(sync)(actionCtx(fakeMutationCtx()), { userId: A }).then(
        () => 'answered',
        (error: unknown) => (error as Error).message,
      );
      await jest.advanceTimersByTimeAsync(REVENUECAT_TIMEOUT_MS - 1);
      expect(signal?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(await settled).toBe('cancelled');
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects with the release error when giving back a failed refresh fails too', async () => {
    fetchMock.mockImplementation(async () => answer(503, {}));
    const releaseLost = new Error('release failed');
    const ctx = actionCtx(fakeMutationCtx(), { subject: A, issuer: 'https://clerk.example.com' });
    const runMutation = async (ref: unknown, args: unknown) => (getFunctionName(ref as never) === 'entitlements:releaseRefresh' ? Promise.reject(releaseLost) : ctx.runMutation(ref, args));
    await expect(handlerOf(refresh)({ ...ctx, runMutation }, {})).rejects.toBe(releaseLost);
  });

  it('dates an answer from when RevenueCat was asked, and counts a sandbox purchase only when told to', async () => {
    const sandbox = { subscriber: { ...subscriber({ Subscriptions: { expires_date: null, product_identifier: 'annual' } }).subscriber, subscriptions: { annual: { is_sandbox: true } } } };
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    fetchMock.mockImplementation(async () => {
      clock.mockReturnValue(9_000);
      return answer(200, sandbox);
    });
    const db = fakeMutationCtx();
    expect(await handlerOf(sync)(actionCtx(db), { userId: A })).toMatchObject({ active: false });
    expect(db.rows('entitlement_syncs')).toEqual([{ userId: A, syncedAt: 1_000, lastClaimedAt: 1_000, syncedClaim: 1_000 }]);
    process.env.REVENUECAT_COUNT_SANDBOX = 'true';
    try {
      expect(await handlerOf(sync)(actionCtx(db), { userId: A })).toMatchObject({ active: true });
    } finally {
      delete process.env.REVENUECAT_COUNT_SANDBOX;
    }
  });

  it('refuses without a key, and keeps the error a failed store throws', async () => {
    const lost = new Error('store failed');
    const ctx = actionCtx(fakeMutationCtx());
    const failingStore = { runMutation: async (ref: unknown, args: unknown) => getFunctionName(ref as never) === 'entitlements:store' ? Promise.reject(lost) : ctx.runMutation(ref, args) };
    await expect(handlerOf(sync)(failingStore, { userId: A })).rejects.toBe(lost);
    delete process.env.REVENUECAT_SECRET_API_KEY;
    const refused: unknown = await handlerOf(sync)(actionCtx(fakeMutationCtx()), { userId: A }).catch((error: unknown) => error);
    expect(String(refused)).toBe('Error: REVENUECAT_SECRET_API_KEY is not set');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refresh: stores and answers the state, then answers the stored state while throttled', async () => {
    const db = fakeMutationCtx();
    const run = () => handlerOf(refresh)(actionCtx(db, { subject: A, issuer: 'https://clerk.example.com' }), {});
    expect(await run()).toEqual({ active: true });
    expect(await run()).toEqual({ active: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(db.rows('entitlements')).toEqual([expect.objectContaining({ userId: A, active: true })]);
  });
});

describe('the backfill before enforcement', () => {
  const originalFetch = global.fetch;
  let previousKey: string | undefined;
  const subscriberAnswer = { ok: true, status: 200, json: async () => ({ subscriber: { entitlements: { Subscriptions: { expires_date: null, product_identifier: 'lifetime' } } } }) };
  const failing = { ok: false, status: 500, json: async () => ({}) };

  beforeEach(() => {
    previousKey = process.env.REVENUECAT_SECRET_API_KEY;
    process.env.REVENUECAT_SECRET_API_KEY = 'sk_test';
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    if (previousKey === undefined) delete process.env.REVENUECAT_SECRET_API_KEY;
    else process.env.REVENUECAT_SECRET_API_KEY = previousKey;
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const queries: Record<string, unknown> = { 'entitlements:knownUserIds': knownUserIds, 'entitlements:syncedSince': syncedSince };
  const mutations: Record<string, unknown> = { 'entitlements:store': store, 'entitlements:claimRefresh': claimRefresh, 'entitlements:releaseRefresh': releaseRefresh };
  function backfillCtx(db: ReturnType<typeof fakeMutationCtx>) {
    const scheduled: { delayMs: number; args: unknown }[] = [];
    return {
      scheduled,
      ctx: {
        runQuery: async (ref: unknown, args: unknown) => handlerOf(queries[getFunctionName(ref as never)])(db.ctx, args),
        runMutation: async (ref: unknown, args: unknown) => handlerOf(mutations[getFunctionName(ref as never)])(db.ctx, args),
        scheduler: { runAfter: async (delayMs: number, _ref: unknown, args: unknown) => void scheduled.push({ delayMs, args }) },
      },
    };
  }
  const session = (userId: string, i = 0) => ({ userId, sessionId: `s${i}`, meet: 'M', sessionNumber: 1, platform: 'Red', athleteNames: [], updatedAt: 1 });

  it('lists each user once, in id order, however many rows they have', async () => {
    const db = fakeMutationCtx({ saved_sessions: ['user_b', 'user_a', 'user_b', 'user_c'].map(session) });
    const ids = handlerOf<Record<string, unknown>, string[]>(knownUserIds);
    expect(await ids(db.ctx, { table: 'saved_sessions', after: '', limit: 10 })).toEqual(['user_a', 'user_b', 'user_c']);
    expect(await ids(db.ctx, { table: 'saved_sessions', after: 'user_a', limit: 1 })).toEqual(['user_b']);
  });

  it('stores what RevenueCat says for each known user, then moves on to the next table with the same start', async () => {
    global.fetch = jest.fn(async () => subscriberAnswer) as never;
    const db = fakeMutationCtx({ saved_sessions: [session(A)] });
    const { ctx, scheduled } = backfillCtx(db);
    expect(await handlerOf(backfillKnownUsers)(ctx, { since: 5 })).toEqual({ table: 'saved_sessions', users: 1, stopped: false, synced: 1, active: 1, failed: 0, skipped: 0 });
    expect(db.rows('entitlements')).toEqual([expect.objectContaining({ userId: A, active: true })]);
    expect(scheduled).toEqual([{ delayMs: BACKFILL_PAUSE_MS, args: { table: 'user_preferences', since: 5 } }]);
  });

  it('skips users already asked during this run (in several tables)', async () => {
    global.fetch = jest.fn(async () => subscriberAnswer) as never;
    const db = fakeMutationCtx({ user_preferences: [{ userId: A, autoUnsaveStartedSessions: false, updatedAt: 1 }], entitlement_syncs: [{ userId: A, syncedAt: 10 }] });
    const { ctx } = backfillCtx(db);
    expect(await handlerOf(backfillKnownUsers)(ctx, { table: 'user_preferences', since: 10 })).toMatchObject({ synced: 0, skipped: 1 });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('continues a full batch after its last user, counting one failure without stopping; the last table ends the chain', async () => {
    global.fetch = jest.fn(async (url: string) => (url.endsWith('user_005') ? failing : subscriberAnswer)) as never;
    const prefs = Array.from({ length: BACKFILL_BATCH }, (_, i) => ({ userId: `user_${String(i).padStart(3, '0')}`, autoUnsaveStartedSessions: false, updatedAt: 1 }));
    const { ctx, scheduled } = backfillCtx(fakeMutationCtx({ user_preferences: prefs }));
    const counts = await handlerOf<Record<string, unknown>, Record<string, unknown>>(backfillKnownUsers)(ctx, { table: 'user_preferences', since: 1 });
    expect(counts).toMatchObject({ synced: BACKFILL_BATCH - 1, failed: 1, users: BACKFILL_BATCH, stopped: false });
    expect(scheduled).toEqual([{ delayMs: BACKFILL_PAUSE_MS, args: { table: 'user_preferences', after: `user_${String(BACKFILL_BATCH - 1).padStart(3, '0')}`, since: 1 } }]);

    const last = backfillCtx(fakeMutationCtx({ api_tokens: [{ tokenId: 't', userId: A, client: 'cli', createdAt: 1, expiresAt: 2 }] }));
    global.fetch = jest.fn(async () => subscriberAnswer) as never;
    expect(await handlerOf(backfillKnownUsers)(last.ctx, { table: 'api_tokens', since: 1 })).toMatchObject({ synced: 1 });
    expect(last.scheduled).toEqual([]);
  });

  it('stops when every user in a batch fails (RevenueCat or the key is down), instead of marching on', async () => {
    global.fetch = jest.fn(async () => failing) as never;
    const { ctx, scheduled } = backfillCtx(fakeMutationCtx({ saved_sessions: [session(A), session('user_b', 1)] }));
    expect(await handlerOf(backfillKnownUsers)(ctx, {})).toMatchObject({ failed: 2, synced: 0, stopped: true });
    expect(scheduled).toEqual([]);
  });

  it('counts an unreachable or unreadable answer as one failure, logs it, and rejects when the next run cannot be scheduled', async () => {
    const reset = new Error('socket hang up');
    const unreadable = { ok: true, status: 200, json: async () => ({ subscriber: { entitlements: { Subscriptions: { expires_date: 'soon' } } } }) };
    global.fetch = jest.fn(async (url: string) => {
      if (url.endsWith('u0')) throw reset;
      return url.endsWith('u1') ? unreadable : subscriberAnswer;
    }) as never;
    const { ctx } = backfillCtx(fakeMutationCtx());
    expect(await handlerOf(backfillUsers)(ctx, { userIds: ['u0', 'u1', 'u2'], since: 1 })).toMatchObject({ synced: 1, failed: 2, stopped: false });
    expect(jest.mocked(console.error).mock.calls[0]?.[1]).toBe(reset);
    const full = new Error('scheduler is full');
    const ids = Array.from({ length: BACKFILL_BATCH + 1 }, (_, i) => `v${i}`);
    await expect(handlerOf(backfillUsers)({ ...ctx, scheduler: { runAfter: async () => Promise.reject(full) } }, { userIds: ids, since: 1 })).rejects.toBe(full);
  });

  it('works through a list of any length, a batch a run', async () => {
    global.fetch = jest.fn(async () => subscriberAnswer) as never;
    const ids = Array.from({ length: BACKFILL_BATCH + 3 }, (_, i) => `u${i}`);
    const { ctx, scheduled } = backfillCtx(fakeMutationCtx());
    expect(await handlerOf(backfillUsers)(ctx, { userIds: ids, since: 1 })).toMatchObject({ synced: BACKFILL_BATCH, remaining: 3, stopped: false });
    expect(scheduled).toEqual([{ delayMs: BACKFILL_PAUSE_MS, args: { userIds: ids.slice(BACKFILL_BATCH), since: 1 } }]);
  });
});
