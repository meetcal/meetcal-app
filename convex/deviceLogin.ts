import { v } from 'convex/values';
import { randomHex, sha256Hex } from './lib/tokens';
import { internal } from './_generated/api';
import { action, internalMutation, mutation, query, type QueryCtx } from './_generated/server';
import { appIdentity, isMeetCalToken } from './lib/access';
import { apiError } from './lib/validation';
import { recordTokenEvictingTheOldest, signApiToken, tokenRow, tokensConfigured, type IssuedToken } from './apiTokens';

export const DEVICE_LOGIN_TTL_MS = 10 * 60 * 1000;
export const DEVICE_LOGIN_POLL_INTERVAL_S = 5;
const POLL_TIMER_JITTER_MS = 1000;
export const MAX_DEVICE_NAME_LENGTH = 64;
export const DEVICE_LOGIN_PRUNE_BATCH = 20;
export const DEFAULT_VERIFICATION_URL = 'https://meetcal.app/link';
export const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
export const USER_CODE_LENGTH = 8;

export function normalizeUserCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z]/g, '');
}

export function formatUserCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function userCodeFrom(bytes: Uint8Array): string | null {
  const limit = 256 - (256 % USER_CODE_ALPHABET.length);
  let code = '';
  for (const byte of bytes) {
    if (byte >= limit) continue;
    code += USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length];
    if (code.length === USER_CODE_LENGTH) return code;
  }
  return null;
}

async function requireClerkUser(ctx: Pick<QueryCtx, 'auth'>): Promise<string> {
  const identity = await appIdentity(ctx);
  if (!identity || isMeetCalToken(identity)) throw apiError(401, 'unauthorized');
  return identity.subject;
}

const openLogin = async (ctx: QueryCtx, userCode: string, now: number) => {
  const code = normalizeUserCode(userCode);
  if (code.length !== USER_CODE_LENGTH) return null;
  const rows = await ctx.db
    .query('device_logins')
    .withIndex('by_userCode', (q) => q.eq('userCode', code))
    .take(DEVICE_LOGIN_PRUNE_BATCH);
  return rows.find((row) => row.expiresAt > now) ?? null;
};

const pendingLogin = async (ctx: QueryCtx, userCode: string, now: number) => {
  const row = await openLogin(ctx, userCode, now);
  return row?.status === 'pending' ? row : null;
};

export const create = internalMutation({
  args: { deviceCodeHash: v.string(), userCode: v.string(), deviceName: v.string(), now: v.number() },
  handler: async (ctx, { deviceCodeHash, userCode, deviceName, now }): Promise<boolean> => {
    const expired = await ctx.db
      .query('device_logins')
      .withIndex('by_expiresAt', (q) => q.lte('expiresAt', now))
      .take(DEVICE_LOGIN_PRUNE_BATCH);
    for (const row of expired) await ctx.db.delete(row._id);
    const sameCode = await ctx.db
      .query('device_logins')
      .withIndex('by_userCode', (q) => q.eq('userCode', userCode))
      .take(DEVICE_LOGIN_PRUNE_BATCH);
    if (sameCode.some((row) => row.expiresAt > now)) return false;
    await ctx.db.insert('device_logins', {
      deviceCodeHash,
      userCode,
      deviceName,
      status: 'pending',
      createdAt: now,
      expiresAt: now + DEVICE_LOGIN_TTL_MS,
    });
    return true;
  },
});

export const start = action({
  args: { deviceName: v.string() },
  handler: async (
    ctx,
    args,
  ): Promise<{ deviceCode: string; userCode: string; verificationUrl: string; expiresAt: number; interval: number }> => {
    const deviceName = args.deviceName.trim().slice(0, MAX_DEVICE_NAME_LENGTH);
    if (deviceName === '') throw apiError(400, 'deviceName is required');
    if (!tokensConfigured()) throw apiError(503, 'sign-in tokens are not configured');
    const deviceCode = randomHex(32);
    const deviceCodeHash = await sha256Hex(deviceCode);
    const now = Date.now();
    for (let attempt = 0; attempt < 5; attempt++) {
      const userCode = userCodeFrom(crypto.getRandomValues(new Uint8Array(32)));
      if (userCode === null) continue;
      if (await ctx.runMutation(internal.deviceLogin.create, { deviceCodeHash, userCode, deviceName, now })) {
        return {
          deviceCode,
          userCode: formatUserCode(userCode),
          verificationUrl: process.env.DEVICE_LOGIN_URL || DEFAULT_VERIFICATION_URL,
          expiresAt: now + DEVICE_LOGIN_TTL_MS,
          interval: DEVICE_LOGIN_POLL_INTERVAL_S,
        };
      }
    }
    throw apiError(503, 'could not start a login; try again');
  },
});

type PollStatus = 'pending' | 'slow_down' | 'denied' | 'expired' | 'collected';
type Claim = { status: PollStatus } | { status: 'approved'; userId: string };

async function loginByDeviceCodeHash(ctx: QueryCtx, deviceCodeHash: string) {
  return await ctx.db
    .query('device_logins')
    .withIndex('by_deviceCodeHash', (q) => q.eq('deviceCodeHash', deviceCodeHash))
    .first();
}

export const claim = internalMutation({
  args: { deviceCodeHash: v.string(), now: v.number() },
  handler: async (ctx, { deviceCodeHash, now }): Promise<Claim> => {
    const row = await loginByDeviceCodeHash(ctx, deviceCodeHash);
    if (!row) return { status: 'expired' };
    if (row.expiresAt <= now) {
      await ctx.db.delete(row._id);
      return { status: 'expired' };
    }
    if (row.status === 'denied') {
      await ctx.db.delete(row._id);
      return { status: 'denied' };
    }
    if (row.status === 'collected') return { status: 'collected' };
    if (row.status === 'approved' && row.approvedBy !== undefined) return { status: 'approved', userId: row.approvedBy };
    const earliestNextPollMs = DEVICE_LOGIN_POLL_INTERVAL_S * 1000 - POLL_TIMER_JITTER_MS;
    const tooSoon = row.lastPolledAt !== undefined && now - row.lastPolledAt < earliestNextPollMs;
    await ctx.db.patch(row._id, { lastPolledAt: now });
    return { status: tooSoon ? 'slow_down' : 'pending' };
  },
});

export const collectWithToken = internalMutation({
  args: { deviceCodeHash: v.string(), now: v.number(), token: v.object(tokenRow) },
  handler: async (ctx, { deviceCodeHash, now, token }): Promise<'approved' | 'denied' | 'expired' | 'collected'> => {
    const row = await loginByDeviceCodeHash(ctx, deviceCodeHash);
    if (!row || row.expiresAt <= now) return 'expired';
    if (row.status === 'approved' && row.approvedBy === token.userId) {
      await recordTokenEvictingTheOldest(ctx, token);
      await ctx.db.patch(row._id, { status: 'collected' });
      return 'approved';
    }
    if (row.status === 'denied') {
      await ctx.db.delete(row._id);
      return 'denied';
    }
    return row.status === 'collected' ? 'collected' : 'expired';
  },
});

export const poll = action({
  args: { deviceCode: v.string() },
  handler: async (ctx, { deviceCode }): Promise<{ status: PollStatus } | ({ status: 'approved' } & IssuedToken)> => {
    const deviceCodeHash = await sha256Hex(deviceCode);
    const standing = await ctx.runMutation(internal.deviceLogin.claim, { deviceCodeHash, now: Date.now() });
    if (standing.status !== 'approved') return { status: standing.status };
    const { row, ...issued } = await signApiToken(standing.userId, 'cli');
    const collected = await ctx.runMutation(internal.deviceLogin.collectWithToken, { deviceCodeHash, now: Date.now(), token: row });
    return collected === 'approved' ? { status: 'approved', ...issued } : { status: collected };
  },
});

export const describe = query({
  args: { userCode: v.string() },
  handler: async (ctx, { userCode }) => {
    await requireClerkUser(ctx);
    const row = await pendingLogin(ctx, userCode, Date.now());
    return row ? { deviceName: row.deviceName, createdAt: row.createdAt, expiresAt: row.expiresAt } : null;
  },
});

export const approve = mutation({
  args: { userCode: v.string() },
  handler: async (ctx, { userCode }) => {
    const userId = await requireClerkUser(ctx);
    const deleted = await ctx.db
      .query('deleted_users')
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .first();
    if (deleted) throw apiError(403, 'account deleted');
    const row = await pendingLogin(ctx, userCode, Date.now());
    if (!row) throw apiError(404, 'this code has expired or was already used');
    await ctx.db.patch(row._id, { status: 'approved', approvedBy: userId });
    return { ok: true };
  },
});

export const deny = mutation({
  args: { userCode: v.string() },
  handler: async (ctx, { userCode }) => {
    const userId = await requireClerkUser(ctx);
    const row = await openLogin(ctx, userCode, Date.now());
    if (!row || (row.status === 'approved' && row.approvedBy !== userId) || row.status === 'collected' || row.status === 'denied') {
      throw apiError(404, 'this code has expired or was already used');
    }
    await ctx.db.patch(row._id, { status: 'denied' });
    return { ok: true };
  },
});
