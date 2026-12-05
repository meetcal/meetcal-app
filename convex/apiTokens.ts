import { v } from 'convex/values';
import { internal } from './_generated/api';
import { action, httpAction, internalMutation, internalQuery, mutation, type ActionCtx, type MutationCtx } from './_generated/server';
import { isMeetCalToken, meetcalTokenIssuer } from './lib/access';
import { parseSigningJwk, publicJwk, signJwt } from './lib/jwt';
import { apiError } from './lib/validation';

export const API_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const API_TOKEN_AUDIENCE = 'meetcal';
export const MAX_API_TOKENS_PER_USER = 20;

const client = v.union(v.literal('cli'), v.literal('siri'));

export const tokenRow = { tokenId: v.string(), userId: v.string(), client, createdAt: v.number(), expiresAt: v.number() };
type TokenRow = { tokenId: string; userId: string; client: 'cli' | 'siri'; createdAt: number; expiresAt: number };

export async function recordTokenEvictingTheOldest(ctx: MutationCtx, row: TokenRow): Promise<void> {
  const deleted = await ctx.db
    .query('deleted_users')
    .withIndex('by_userId', (q) => q.eq('userId', row.userId))
    .first();
  if (deleted) throw apiError(403, 'account deleted');
  const held = await ctx.db
    .query('api_tokens')
    .withIndex('by_userId', (q) => q.eq('userId', row.userId))
    .take(MAX_API_TOKENS_PER_USER);
  const oldestFirst = held.sort((a, b) => a.createdAt - b.createdAt);
  for (const evicted of oldestFirst.slice(0, Math.max(0, held.length - MAX_API_TOKENS_PER_USER + 1))) await ctx.db.delete(evicted._id);
  await ctx.db.insert('api_tokens', row);
}

export const record = internalMutation({
  args: tokenRow,
  handler: async (ctx, row) => await recordTokenEvictingTheOldest(ctx, row),
});

export type IssuedToken = { token: string; tokenId: string; expiresAt: number };

export function tokensConfigured(): boolean {
  return parseSigningJwk(process.env.MEETCAL_TOKEN_SIGNING_KEY) !== null && meetcalTokenIssuer() !== undefined;
}

export type SignedToken = IssuedToken & { row: TokenRow };

export async function signApiToken(userId: string, client: 'cli' | 'siri'): Promise<SignedToken> {
  const key = parseSigningJwk(process.env.MEETCAL_TOKEN_SIGNING_KEY);
  const issuer = meetcalTokenIssuer();
  if (!key || !issuer) {
    console.error('apiTokens: MEETCAL_TOKEN_SIGNING_KEY or CONVEX_SITE_URL is not set');
    throw apiError(503, 'sign-in tokens are not configured');
  }
  const tokenId = crypto.randomUUID();
  const createdAt = Date.now();
  const expiresAt = createdAt + API_TOKEN_TTL_MS;
  const token = await signJwt(key, {
    iss: issuer,
    sub: userId,
    aud: API_TOKEN_AUDIENCE,
    iat: Math.floor(createdAt / 1000),
    exp: Math.floor(expiresAt / 1000),
    tid: tokenId,
  });
  return { token, tokenId, expiresAt, row: { tokenId, userId, client, createdAt, expiresAt } };
}

export async function mintApiToken(ctx: Pick<ActionCtx, 'runMutation'>, userId: string, client: 'cli' | 'siri'): Promise<IssuedToken> {
  const { row, ...issued } = await signApiToken(userId, client);
  await ctx.runMutation(internal.apiTokens.record, row);
  return issued;
}

export const issue = action({
  args: { client },
  handler: async (ctx, args): Promise<IssuedToken> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || isMeetCalToken(identity)) throw apiError(401, 'unauthorized');
    return await mintApiToken(ctx, identity.subject, args.client);
  },
});

export const revoke = mutation({
  args: { tokenId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw apiError(401, 'unauthorized');
    const ownToken = isMeetCalToken(identity) ? identity.tid : args.tokenId;
    if (typeof ownToken !== 'string' || ownToken === '') throw apiError(400, 'tokenId is required');
    const row = await ctx.db
      .query('api_tokens')
      .withIndex('by_tokenId', (q) => q.eq('tokenId', ownToken))
      .unique();
    if (row && row.userId === identity.subject) await ctx.db.delete(row._id);
    return null;
  },
});

export const revokeAllCli = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || isMeetCalToken(identity)) throw apiError(401, 'unauthorized');
    const rows = await ctx.db
      .query('api_tokens')
      .withIndex('by_userId', (q) => q.eq('userId', identity.subject))
      .take(MAX_API_TOKENS_PER_USER);
    let ended = 0;
    for (const row of rows) {
      if (row.client !== 'cli') continue;
      await ctx.db.delete(row._id);
      ended++;
    }
    const approved = await ctx.db
      .query('device_logins')
      .withIndex('by_approvedBy', (q) => q.eq('approvedBy', identity.subject))
      .take(MAX_API_TOKENS_PER_USER);
    for (const login of approved) if (login.status === 'approved') await ctx.db.patch(login._id, { status: 'denied' });
    return { ended };
  },
});

export const isLive = internalQuery({
  args: { tokenId: v.string(), userId: v.string() },
  handler: async (ctx, { tokenId, userId }) => {
    const row = await ctx.db
      .query('api_tokens')
      .withIndex('by_tokenId', (q) => q.eq('tokenId', tokenId))
      .unique();
    return row !== null && row.userId === userId;
  },
});

export const jwks = httpAction(async () => {
  const key = parseSigningJwk(process.env.MEETCAL_TOKEN_SIGNING_KEY);
  return new Response(JSON.stringify({ keys: key ? [publicJwk(key)] : [] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': key ? 'public, max-age=3600' : 'no-store' },
  });
});
