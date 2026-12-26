import * as fc from 'fast-check';
import { ConvexError } from 'convex/values';
import { expect, it, vi } from 'vitest';
import { api, internal } from '../../convex/_generated/api';
import type { EntitlementState } from '../../convex/entitlements';
import { ENTITLEMENT_REFRESH_INTERVAL_MS, SUBSCRIPTION_ENTITLEMENT_ID } from '../../convex/lib/access';
import {
  advanceClock,
  advanceClockThroughJobs,
  chaosBackend,
  dueJobs,
  errorText,
  injectedFailure,
  INJECTED_FAILURE,
  installChaosClock,
  interruptBeforeSteps,
  nextJobAt,
  pendingJobs,
  runJobsByHand,
  withActionSteps,
  type ChaosBackend,
} from './world';

const START = Date.parse('2026-08-03T15:00:00Z');
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
const REVENUECAT_KEY = 'sk_chaos_revenuecat';
const WEBHOOK_AUTH = 'Bearer chaos-webhook';
const REVENUECAT_SUBSCRIBERS_URL = 'https://api.revenuecat.com/v1/subscribers/';
const PRODUCT_ID = 'meetcal_annual';
const REVENUECAT_OUTAGE = 'RevenueCat answered 503';
const MAX_SETTLE_ROUNDS = 40;

const clock = installChaosClock(START);

const USERS = ['user_ann', 'user_bo', 'user_cy'] as const;

type Subscription = { kind: 'none' } | { kind: 'subscribed'; expiresInMs: number } | { kind: 'sandbox'; expiresInMs: number };

type Answer = { userId: string; askedAt: number; state: EntitlementState; askedBy: number | null };

const fakeRevenueCat = () => {
  const subscriptions = new Map<string, { kind: 'none' } | { kind: 'subscribed' | 'sandbox'; expiresAt: number }>();
  const answers: Answer[] = [];
  const runningAsks: number[] = [];
  const completedAsks = new Set<number>();
  let nextAsk = 0;
  let outage = false;

  const subscriberBody = (userId: string) => {
    const subscription = subscriptions.get(userId) ?? { kind: 'none' as const };
    if (subscription.kind === 'none') return { subscriber: { entitlements: {}, subscriptions: {} } };
    const expires = new Date(subscription.expiresAt).toISOString();
    return {
      subscriber: {
        entitlements: { [SUBSCRIPTION_ENTITLEMENT_ID]: { product_identifier: PRODUCT_ID, expires_date: expires, grace_period_expires_date: null } },
        subscriptions: { [PRODUCT_ID]: { is_sandbox: subscription.kind === 'sandbox', store: 'app_store', expires_date: expires } },
      },
    };
  };

  const expectedState = (userId: string, now: number): EntitlementState => {
    const subscription = subscriptions.get(userId) ?? { kind: 'none' as const };
    if (subscription.kind === 'none') return { active: false, expiresAt: null, productId: null };
    if (subscription.kind === 'sandbox') return { active: false, expiresAt: subscription.expiresAt, productId: PRODUCT_ID };
    return { active: subscription.expiresAt > now, expiresAt: subscription.expiresAt, productId: PRODUCT_ID };
  };

  const handle = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (!url.startsWith(REVENUECAT_SUBSCRIBERS_URL)) return new Response(null, { status: 404 });
    if (outage) return new Response(null, { status: 503 });
    const userId = decodeURIComponent(url.slice(REVENUECAT_SUBSCRIBERS_URL.length));
    const askedAt = Date.now();
    answers.push({ userId, askedAt, state: expectedState(userId, askedAt), askedBy: runningAsks.at(-1) ?? null });
    advanceClock(1);
    return Response.json(subscriberBody(userId));
  };

  const ask = async (run: () => Promise<unknown>) => {
    const id = nextAsk;
    nextAsk += 1;
    runningAsks.push(id);
    try {
      await run();
      completedAsks.add(id);
    } finally {
      runningAsks.pop();
    }
  };

  const newestCompletedAsk = (userId: string) =>
    Math.max(-Infinity, ...answers.filter((answer) => answer.userId === userId && answer.askedBy !== null && completedAsks.has(answer.askedBy)).map((answer) => answer.askedAt));

  return {
    handle,
    answers,
    ask,
    newestCompletedAsk,
    expectedState,
    subscribe: (userId: string, subscription: Subscription) => {
      subscriptions.set(userId, subscription.kind === 'none' ? subscription : { kind: subscription.kind, expiresAt: Date.now() + subscription.expiresInMs });
    },
    setOutage: (down: boolean) => {
      outage = down;
    },
  };
};

type RevenueCat = ReturnType<typeof fakeRevenueCat>;

const user = fc.nat({ max: USERS.length - 1 });

const subscription: fc.Arbitrary<Subscription> = fc.oneof(
  fc.constant({ kind: 'none' as const }),
  fc.record({ kind: fc.constant('subscribed' as const), expiresInMs: fc.constantFrom(-DAY, 2 * MINUTE, 30 * DAY) }),
  fc.record({ kind: fc.constant('sandbox' as const), expiresInMs: fc.constant(30 * DAY) }),
);

const THE_INTERRUPTED_USER = USERS.length;

const worldChangeOf = (who: fc.Arbitrary<number>) =>
  fc.oneof(
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('subscribe' as const), user: who, subscription }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('outage' as const), down: fc.boolean() }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('deleteUser' as const), user: who }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('sync' as const), user: who }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('refresh' as const), user: who }) },
  );

const worldChange = worldChangeOf(user);
type WorldChange = typeof worldChange extends fc.Arbitrary<infer T> ? T : never;

const mostlyTheInterruptedUser = fc.oneof({ weight: 3, arbitrary: fc.constant(THE_INTERRUPTED_USER) }, { weight: 1, arbitrary: user });

const ENTITLEMENT_STEPS = [
  'apiTokens:isLive',
  'entitlements:claimRefresh',
  'entitlements:knownUserIds',
  'entitlements:releaseRefresh',
  'entitlements:store',
  'entitlements:syncedSince',
] as const;

const interruption = fc.record({
  before: fc.oneof({ weight: 3, arbitrary: fc.constant('entitlements:store' as const) }, { weight: 2, arbitrary: fc.constantFrom(...ENTITLEMENT_STEPS) }),
  occurrence: fc.nat({ max: 2 }),
  what: fc.oneof(
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('change' as const), change: worldChangeOf(mostlyTheInterruptedUser) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('clock' as const), ms: fc.constantFrom(SECOND, ENTITLEMENT_REFRESH_INTERVAL_MS + SECOND, 3 * MINUTE) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('fail' as const) }) },
  ),
});
type Interruption = typeof interruption extends fc.Arbitrary<infer T> ? T : never;

const interruptions = fc.array(interruption, { maxLength: 3 });

const command = fc.oneof(
  { weight: 4, arbitrary: worldChange },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('interruptedRefresh' as const), user, interruptions }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('interruptedSync' as const), user, interruptions }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('webhook' as const), users: fc.subarray([...USERS.keys()], { minLength: 1 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('backfill' as const), interruptions }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('runDueJobs' as const), interruptions }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('advance' as const), ms: fc.constantFrom(SECOND, ENTITLEMENT_REFRESH_INTERVAL_MS + SECOND, 5 * MINUTE, DAY) }) },
);
type Command = typeof command extends fc.Arbitrary<infer T> ? T : never;

const isExpectedFailure = (error: unknown) => {
  const message = errorText(error);
  return message.includes(INJECTED_FAILURE) || message.includes(REVENUECAT_OUTAGE);
};

const tolerateExpectedFailures = async (run: () => Promise<unknown>) => {
  await run().catch((error: unknown) => {
    if (!isExpectedFailure(error)) throw error;
  });
};

const applyChange = async (t: ChaosBackend, revenueCat: RevenueCat, change: WorldChange) => {
  const userId = 'user' in change ? USERS[change.user]! : '';
  switch (change.kind) {
    case 'subscribe':
      revenueCat.subscribe(userId, change.subscription);
      return;
    case 'outage':
      revenueCat.setOutage(change.down);
      return;
    case 'deleteUser':
      await t.mutation(internal.users.deleteUserData, { userId });
      return;
    case 'sync':
      await tolerateExpectedFailures(() => revenueCat.ask(() => t.action(internal.entitlements.sync, { userId })));
      return;
    case 'refresh':
      try {
        await tolerateExpectedFailures(() => revenueCat.ask(() => t.withIdentity({ subject: userId }).action(api.entitlements.refresh, {})));
      } catch (error) {
        if (!(error instanceof ConvexError) || error.data.status !== 503) throw error;
        const { syncs } = await storedEntitlements(t);
        const claim = syncs.find((row) => row.userId === userId);
        expect(['pending', 'failed']).toContain(claim?.verification);
        if (claim?.verification === 'pending') expect(claim.lastClaimedAt).toBeGreaterThan(Date.now() - ENTITLEMENT_REFRESH_INTERVAL_MS);
      }
      return;
  }
};

const interruptedSteps = (t: ChaosBackend, revenueCat: RevenueCat, planned: readonly Interruption[], interruptedUser = 0) =>
  interruptBeforeSteps(planned, async (what, step) => {
    switch (what.kind) {
      case 'change':
        await applyChange(t, revenueCat, 'user' in what.change && what.change.user === THE_INTERRUPTED_USER ? { ...what.change, user: interruptedUser } : what.change);
        return;
      case 'clock':
        advanceClock(what.ms);
        return;
      case 'fail':
        throw injectedFailure(step);
    }
  });

const runDueJobs = async (t: ChaosBackend) => {
  for (const outcome of await runJobsByHand(t, await dueJobs(t))) {
    if (outcome.error !== undefined && !isExpectedFailure(outcome.error)) throw outcome.error;
  }
};

const postWebhook = async (t: ChaosBackend, userIds: readonly string[]) => {
  const [first, ...others] = userIds;
  const response = await t.fetch('/revenuecat/webhook', {
    method: 'POST',
    headers: { authorization: WEBHOOK_AUTH, 'content-type': 'application/json' },
    body: JSON.stringify({ event: { type: 'RENEWAL', app_user_id: first, aliases: others } }),
  });
  expect([200, 500]).toContain(response.status);
};

const applyCommand = async (t: ChaosBackend, revenueCat: RevenueCat, next: Command) => {
  switch (next.kind) {
    case 'subscribe':
    case 'outage':
    case 'deleteUser':
    case 'sync':
    case 'refresh':
      await applyChange(t, revenueCat, next);
      return;
    case 'interruptedRefresh':
      await withActionSteps(interruptedSteps(t, revenueCat, next.interruptions, next.user), () => applyChange(t, revenueCat, { kind: 'refresh', user: next.user }));
      return;
    case 'interruptedSync':
      await withActionSteps(interruptedSteps(t, revenueCat, next.interruptions, next.user), () => applyChange(t, revenueCat, { kind: 'sync', user: next.user }));
      return;
    case 'webhook':
      await postWebhook(t, next.users.map((index) => USERS[index]!));
      return;
    case 'backfill':
      await withActionSteps(interruptedSteps(t, revenueCat, next.interruptions), () =>
        tolerateExpectedFailures(() => t.action(internal.entitlements.backfillKnownUsers, {})),
      );
      return;
    case 'runDueJobs':
      await withActionSteps(interruptedSteps(t, revenueCat, next.interruptions), () => runDueJobs(t));
      return;
    case 'advance':
      await advanceClockThroughJobs(Date.now() + next.ms, () => nextJobAt(t), () => runDueJobs(t));
      return;
  }
};

const storedEntitlements = async (t: ChaosBackend) =>
  await t.run(async (ctx) => ({
    entitlements: await ctx.db.query('entitlements').collect(),
    syncs: await ctx.db.query('entitlement_syncs').collect(),
    tombstones: (await ctx.db.query('deleted_users').collect()).map((row) => row.userId),
  }));

const entitlementProblems = async (t: ChaosBackend, revenueCat: RevenueCat, lastSyncedAt: Map<string, number>) => {
  const { entitlements, syncs, tombstones } = await storedEntitlements(t);
  const deleted = new Set(tombstones);
  const problems: string[] = [];
  for (const row of [...entitlements, ...syncs]) {
    if (deleted.has(row.userId)) problems.push(`${row.userId} was deleted but still has an entitlement row`);
  }
  for (const row of entitlements) {
    const sync = syncs.find((candidate) => candidate.userId === row.userId);
    if (!sync) {
      problems.push(`${row.userId} has an entitlement but no record of when it was asked`);
      continue;
    }
    const answer = revenueCat.answers.find((candidate) => candidate.userId === row.userId && candidate.askedAt === sync.syncedAt);
    const stored = { active: row.active, expiresAt: row.expiresAt, productId: row.productId };
    if (!answer) problems.push(`${row.userId}'s entitlement was stored for an ask RevenueCat never answered (${sync.syncedAt})`);
    else if (JSON.stringify(stored) !== JSON.stringify(answer.state)) {
      problems.push(`${row.userId}'s entitlement ${JSON.stringify(stored)} is not what RevenueCat answered at ${sync.syncedAt}: ${JSON.stringify(answer.state)}`);
    }
  }
  for (const sync of syncs) {
    const newest = revenueCat.newestCompletedAsk(sync.userId);
    if (sync.syncedAt < newest) problems.push(`${sync.userId}'s entitlement is from the ask at ${sync.syncedAt}, older than the completed ask at ${newest}`);
    const before = lastSyncedAt.get(sync.userId) ?? 0;
    if (sync.syncedAt < before) problems.push(`${sync.userId}'s entitlement went back from the ask at ${before} to the one at ${sync.syncedAt}`);
    lastSyncedAt.set(sync.userId, sync.syncedAt);
  }
  return problems;
};

const settle = async (t: ChaosBackend) => {
  for (let round = 0; round < MAX_SETTLE_ROUNDS; round += 1) {
    await runDueJobs(t);
    const next = await nextJobAt(t);
    if (next === null) return;
    advanceClock(Math.max(0, next - Date.now()));
  }
  throw new Error(`scheduled entitlement jobs kept running after ${MAX_SETTLE_ROUNDS} rounds`);
};

const convergenceProblems = async (t: ChaosBackend, revenueCat: RevenueCat) => {
  revenueCat.setOutage(false);
  await settle(t);
  for (const userId of USERS) await t.action(internal.entitlements.sync, { userId });
  const { entitlements, tombstones } = await storedEntitlements(t);
  const problems: string[] = [];
  for (const userId of USERS) {
    const row = entitlements.find((candidate) => candidate.userId === userId);
    if (tombstones.includes(userId)) {
      if (row) problems.push(`${userId} was deleted but a final sync stored an entitlement`);
      continue;
    }
    const expected = revenueCat.answers.filter((answer) => answer.userId === userId).at(-1)?.state;
    const stored = row ? { active: row.active, expiresAt: row.expiresAt, productId: row.productId } : null;
    if (JSON.stringify(stored) !== JSON.stringify(expected)) problems.push(`${userId} holds ${JSON.stringify(stored)} after a final sync, not ${JSON.stringify(expected)}`);
  }
  if ((await pendingJobs(t)).length > 0) problems.push('jobs are still pending after settling');
  return problems;
};

it("keeps each user's entitlement equal to RevenueCat's answer at its newest stored ask, and never revives a deleted user, under interleaved refreshes, syncs, webhooks, backfills, outages and deletions", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.tuple(user, subscription), { maxLength: 3 }), fc.array(command, { minLength: 1, maxLength: 16 }), async (initial, commands) => {
      clock.restartClock();
      vi.stubEnv('REVENUECAT_SECRET_API_KEY', REVENUECAT_KEY);
      vi.stubEnv('REVENUECAT_WEBHOOK_AUTH', WEBHOOK_AUTH);
      const revenueCat = fakeRevenueCat();
      vi.stubGlobal('fetch', revenueCat.handle);
      try {
        const t = chaosBackend();
        for (const userId of USERS) await t.withIdentity({ subject: userId }).mutation(api.users.setAutoUnsave, { enabled: true });
        for (const [index, chosen] of initial) revenueCat.subscribe(USERS[index]!, chosen);
        const lastSyncedAt = new Map<string, number>();
        for (const [index, next] of commands.entries()) {
          await applyCommand(t, revenueCat, next);
          expect(await entitlementProblems(t, revenueCat, lastSyncedAt), `after command ${index} (${next.kind})`).toEqual([]);
        }
        expect(await convergenceProblems(t, revenueCat)).toEqual([]);
      } finally {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
      }
    }),
  );
});
