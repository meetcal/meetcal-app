import { v } from 'convex/values';
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from './_generated/server';
import { requireUserId } from './lib/access';
import { randomHex, sha256Hex } from './lib/tokens';

const MINUTE = 60_000;
const ACCESS_DAYS = 90;
export const ACCESS_SECONDS = ACCESS_DAYS * 86400;
const LIFETIME = ACCESS_SECONDS * 1000;
const MAX_CONNECTIONS = 20;
const BATCH = 200;

export function connectorIssuer() {
  const site = process.env.CONVEX_SITE_URL;
  if (!site) throw new Error('Missing site URL');
  return site === 'https://disciplined-hare-790.convex.site' ? 'https://www.meetcal.app' : site;
}

async function lookup(ctx: QueryCtx, key: string) {
  const row = await ctx.db.query('connector_grants').withIndex('by_key', (q) => q.eq('key', key)).unique();
  return row && row.expiresAt > Date.now() ? row : null;
}

async function busy(ctx: QueryCtx, table: 'connector_clients' | 'connector_grants') {
  const recent = await ctx.db.query(table).withIndex('by_creation_time', (q) => q.gt('_creationTime', Date.now() - MINUTE)).take(100);
  return recent.length >= 100;
}

export const register = internalMutation({
  args: { name: v.string(), redirects: v.array(v.string()) },
  handler: async (ctx, client) => {
    if (await busy(ctx, 'connector_clients')) return null;
    return ctx.db.insert('connector_clients', { ...client, expiresAt: Date.now() + LIFETIME });
  },
});

export const start = internalMutation({
  args: { key: v.string(), clientId: v.string(), redirect: v.string(), state: v.string(), challenge: v.string() },
  handler: async (ctx, request) => {
    const id = ctx.db.normalizeId('connector_clients', request.clientId);
    const client = id && await ctx.db.get('connector_clients', id);
    if (!client || client.expiresAt <= Date.now() || !client.redirects.includes(request.redirect)) return 'invalid';
    if (await busy(ctx, 'connector_grants')) return 'busy';
    await ctx.db.insert('connector_grants', { ...request, name: client.name, stage: 'pending', expiresAt: Date.now() + 10 * MINUTE });
    return 'ok';
  },
});

const requestArgs = { request: v.string() };
export const describe = query({
  args: requestArgs,
  handler: async (ctx, { request }) => {
    await requireUserId(ctx);
    const grant = await lookup(ctx, await sha256Hex(request));
    return grant?.stage === 'pending' ? { name: grant.name, redirect: grant.redirect, days: ACCESS_DAYS } : null;
  },
});

export const decide = mutation({
  args: { ...requestArgs, approve: v.boolean() },
  handler: async (ctx, { request, approve }) => {
    const userId = await requireUserId(ctx);
    const grant = await lookup(ctx, await sha256Hex(request));
    if (grant?.stage !== 'pending') return null;
    const redirect = new URL(grant.redirect);
    redirect.searchParams.set('iss', connectorIssuer());
    if (grant.state) redirect.searchParams.set('state', grant.state);
    if (approve) {
      const held = await ctx.db.query('connector_grants')
        .withIndex('by_userId', (q) => q.eq('userId', userId).gt('expiresAt', Date.now())).take(MAX_CONNECTIONS);
      if (held.length >= MAX_CONNECTIONS) {
        await ctx.db.delete(grant._id);
        redirect.searchParams.set('error', 'access_denied');
        redirect.searchParams.set('error_description', 'Revoke existing MeetCal connections before adding another.');
        return redirect.href;
      }
      const code = randomHex(32);
      await ctx.db.patch(grant._id, {
        key: await sha256Hex(code), stage: 'code', userId, state: '', expiresAt: Date.now() + MINUTE,
      });
      redirect.searchParams.set('code', code);
    } else {
      await ctx.db.delete(grant._id);
      redirect.searchParams.set('error', 'access_denied');
    }
    return redirect.href;
  },
});

export const exchange = internalMutation({
  args: { key: v.string(), clientId: v.string(), challenge: v.string(), redirect: v.string(), tokenHash: v.string() },
  handler: async (ctx, args) => {
    const grant = await lookup(ctx, args.key);
    if (!grant?.userId || grant.stage !== 'code' || grant.clientId !== args.clientId ||
        grant.challenge !== args.challenge || grant.redirect !== args.redirect) return false;
    await ctx.db.patch(grant._id, {
      key: args.tokenHash, stage: 'active', challenge: '', redirect: '', expiresAt: Date.now() + LIFETIME,
    });
    return true;
  },
});

export const owner = internalQuery({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const grant = await lookup(ctx, key);
    if (grant?.stage !== 'active' || !grant.userId) return null;
    const userId = grant.userId;
    const deleted = await ctx.db.query('deleted_users').withIndex('by_userId', (q) => q.eq('userId', userId)).first();
    return deleted ? null : userId;
  },
});

export const revoke = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const grants = await ctx.db.query('connector_grants').withIndex('by_userId', (q) => q.eq('userId', userId)).take(BATCH);
    for (const grant of grants) await ctx.db.delete(grant._id);
    return grants.length;
  },
});

export const cleanup = internalMutation({
  args: {},
  handler: async (ctx) => {
    for (const table of ['connector_grants', 'connector_clients'] as const) {
      const rows = await ctx.db.query(table).withIndex('by_expiry', (q) => q.lte('expiresAt', Date.now())).take(BATCH);
      for (const row of rows) await ctx.db.delete(row._id);
    }
  },
});
