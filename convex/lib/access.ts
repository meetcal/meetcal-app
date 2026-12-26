import { isRecord } from './json';
import type { RegisteredQuery, UserIdentity } from 'convex/server';
import { v, type ObjectType, type PropertyValidators } from 'convex/values';
import { query, type QueryCtx } from '../_generated/server';
import { apiError } from './validation';

export type PremiumMode = 'log' | 'enforce';
export const PREMIUM_MODE: PremiumMode = 'enforce';

let mode: PremiumMode = PREMIUM_MODE;

export function setPremiumModeForTests(next: PremiumMode | null): void {
  mode = next ?? PREMIUM_MODE;
}

export const SUBSCRIPTION_ENTITLEMENT_ID = 'Subscriptions';

export const PREMIUM_FUNCTIONS = [
  'reference:records',
  'reference:recordCategories',
  'reference:standards',
  'reference:qualifyingTotals',
  'reference:qualifyingTotalCategories',
  'reference:intlRankings',
  'reference:nationalRankings',
  'reference:nationalRankingsByYear',
  'reference:wsoList',
  'reference:registrationWsos',
  'reference:wsoAgeGroups',
  'reference:wsoRecords',
  'reference:adaptiveRecords',
  'reference:clubs',
  'reference:clubAthletes',
  'reference:clubMeets',
  'reference:wsoAthletes',
  'reference:clubMeetStats',
  'reference:wsoMeetStats',
  'results:byMeet',
  'results:meetSummaries',
  'results:byNames',
  'results:recent',
  'results:yearBests',
  'results:bests',
  'results:groupMedals',
  'results:athlete',
  'results:search',
  'meets:packageForMeet',
] as const;

export type PremiumFunction = (typeof PREMIUM_FUNCTIONS)[number];

export const PREMIUM_ACTIONS = ['results:leaderboard', 'results:groupYears', 'results:wsoElite'] as const;

export type PremiumAction = (typeof PREMIUM_ACTIONS)[number];

export const ENFORCED_FROM_THE_START: ReadonlySet<string> = new Set<PremiumAction>(PREMIUM_ACTIONS);

export type Caller =
  | { kind: 'anonymous' }
  | { kind: 'free' | 'subscriber'; userId: string; via: 'clerk' | 'meetcal' };

export function meetcalTokenIssuer(): string | undefined {
  return process.env.CONVEX_SITE_URL;
}

export function isMeetCalToken(identity: UserIdentity): boolean {
  const issuer = meetcalTokenIssuer();
  return issuer !== undefined && identity.issuer === issuer;
}

export async function signedInUser(ctx: QueryCtx): Promise<{ userId: string; via: 'clerk' | 'meetcal' } | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  if (!isMeetCalToken(identity)) return { userId: identity.subject, via: 'clerk' };
  const tokenId = identity.tid;
  if (typeof tokenId !== 'string') return null;
  const row = await ctx.db
    .query('api_tokens')
    .withIndex('by_tokenId', (q) => q.eq('tokenId', tokenId))
    .unique();
  if (!row || row.userId !== identity.subject) return null;
  return { userId: identity.subject, via: 'meetcal' };
}

export async function isDeletedUser(ctx: QueryCtx, userId: string): Promise<boolean> {
  const marker = await ctx.db
    .query('deleted_users')
    .withIndex('by_userId', (q) => q.eq('userId', userId))
    .first();
  return marker !== null;
}

export async function refuseDeletedUser(ctx: QueryCtx, userId: string): Promise<void> {
  if (await isDeletedUser(ctx, userId)) throw apiError(403, 'account deleted');
}

export async function requireUserId(ctx: QueryCtx): Promise<string> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity || isMeetCalToken(identity)) throw apiError(401, 'unauthorized');
  await refuseDeletedUser(ctx, identity.subject);
  return identity.subject;
}

export function entitlementIsActive(row: { active: boolean; expiresAt: number | null }, now: number): boolean {
  return row.active && (row.expiresAt === null || row.expiresAt > now);
}

export const ENTITLEMENT_REFRESH_INTERVAL_MS = 60_000;
export const INACTIVE_REFRESH_INTERVAL_MS = 5_000;

export const entitlementSync = (ctx: QueryCtx, userId: string) =>
  ctx.db
    .query('entitlement_syncs')
    .withIndex('by_userId', (q) => q.eq('userId', userId))
    .unique();

type EntitlementSync = Awaited<ReturnType<typeof entitlementSync>>;

const askedWithin = (askedAt: number | undefined, now: number, interval: number) => askedAt !== undefined && now - askedAt < interval;

export const verificationIsPending = (sync: EntitlementSync, now: number): boolean =>
  sync?.verification === 'pending' && askedWithin(sync.lastClaimedAt, now, ENTITLEMENT_REFRESH_INTERVAL_MS);

export const refreshThrottled = (sync: EntitlementSync, active: boolean, now: number): boolean =>
  verificationIsPending(sync, now) || askedWithin(sync?.refreshRequestedAt, now, active ? ENTITLEMENT_REFRESH_INTERVAL_MS : INACTIVE_REFRESH_INTERVAL_MS);

export const verificationPending = () => apiError(503, 'subscription verification pending');

export function requireSettledRefresh(sync: EntitlementSync, now: number): void {
  if (verificationIsPending(sync, now)) throw verificationPending();
}

export async function callerOf(ctx: QueryCtx): Promise<Caller> {
  const user = await signedInUser(ctx);
  if (!user) return { kind: 'anonymous' };
  const kind = await isSubscriber(ctx, user.userId) ? 'subscriber' : 'free';
  return { kind, ...user };
}

export async function isSubscriber(ctx: QueryCtx, userId: string): Promise<boolean> {
  const row = await ctx.db
    .query('entitlements')
    .withIndex('by_userId', (q) => q.eq('userId', userId))
    .unique();
  return row !== null && entitlementIsActive(row, Date.now());
}

export async function currentPasses(ctx: QueryCtx) {
  return await ctx.db.query('access_passes').first();
}

export type Passes = { current: string; previous: string | null } | null;

export async function premiumRead(ctx: QueryCtx, fn: PremiumFunction, pass: string | undefined): Promise<void> {
  checkPass(fn, pass, await currentPasses(ctx));
}

export function checkPass(fn: PremiumFunction | PremiumAction, pass: string | undefined, passes: Passes): void {
  if (pass !== undefined && passes !== null && (pass === passes.current || pass === passes.previous)) return;
  if (mode === 'log' && !ENFORCED_FROM_THE_START.has(fn)) {
    console.log(`[premium] ${fn} ${pass === undefined ? 'without a pass' : 'with a stale pass'}`);
    return;
  }
  throw pass === undefined ? apiError(401, 'access pass required') : apiError(403, 'access pass expired');
}

const passArg = { pass: v.optional(v.string()) };

type WithPass<Args extends PropertyValidators> = ObjectType<Args & typeof passArg>;

export function premiumQuery<Args extends PropertyValidators, Result>(
  fn: PremiumFunction,
  definition: { args: Args; handler: (ctx: QueryCtx, args: WithPass<Args>) => Promise<Result> },
): RegisteredQuery<'public', WithPass<Args>, Promise<Result>> {
  const args: Args & typeof passArg = { ...definition.args, ...passArg };
  return query({
    args,
    handler: async (ctx: QueryCtx, received: WithPass<Args>): Promise<Result> => {
      const sent: unknown = received;
      await premiumRead(ctx, fn, isRecord(sent) && typeof sent.pass === 'string' ? sent.pass : undefined);
      return await definition.handler(ctx, received);
    },
  });
}
