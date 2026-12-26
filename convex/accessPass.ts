import { v } from 'convex/values';
import { randomHex } from './lib/tokens';
import { internal } from './_generated/api';
import { internalAction, internalMutation, internalQuery, query, type QueryCtx } from './_generated/server';
import { callerOf, currentPasses, entitlementSync, requireSettledRefresh, type Passes } from './lib/access';
import { apiError } from './lib/validation';
import { secretsMatch } from './lib/webhookSignature';
import { DAY_MS } from './lib/dates';

export const ACCESS_PASS_ROTATION_MS = DAY_MS;

type PassAnswer = { pass: string; rotatesAt: number };

async function currentPassAnswer(ctx: QueryCtx): Promise<PassAnswer> {
  const passes = await currentPasses(ctx);
  if (!passes) throw apiError(503, 'no access pass yet');
  return { pass: passes.current, rotatesAt: passes.rotatedAt + ACCESS_PASS_ROTATION_MS };
}

export const pass = query({
  args: {},
  handler: async (ctx): Promise<PassAnswer> => {
    const caller = await callerOf(ctx);
    if (caller.kind === 'anonymous') throw apiError(401, 'unauthorized');
    if (caller.kind === 'free') {
      requireSettledRefresh(await entitlementSync(ctx, caller.userId), Date.now());
      throw apiError(403, 'subscription required');
    }
    return await currentPassAnswer(ctx);
  },
});

export const partnerPass = query({
  args: { secret: v.string() },
  handler: async (ctx, { secret }): Promise<PassAnswer> => {
    const expected = process.env.ATLAS_ACCESS_PASS_SECRET;
    if (!expected) throw apiError(503, 'partner access not configured');
    if (!(await secretsMatch(secret, expected))) throw apiError(401, 'unauthorized');
    return await currentPassAnswer(ctx);
  },
});

export const passes = internalQuery({
  args: {},
  handler: async (ctx): Promise<Passes> => {
    const row = await currentPasses(ctx);
    return row === null ? null : { current: row.current, previous: row.previous };
  },
});

export const store = internalMutation({
  args: { pass: v.string(), now: v.number() },
  handler: async (ctx, { pass, now }) => {
    const passes = await currentPasses(ctx);
    if (passes) await ctx.db.patch(passes._id, { current: pass, previous: passes.current, rotatedAt: now });
    else await ctx.db.insert('access_passes', { current: pass, previous: null, rotatedAt: now });
  },
});

export const rotate = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }) => {
    if (dryRun) return;
    const pass = randomHex(32);
    await ctx.runMutation(internal.accessPass.store, { pass, now: Date.now() });
  },
});

export const currentPass = internalQuery({
  args: {},
  handler: async (ctx) => (await currentPasses(ctx))?.current ?? null,
});
