import { v } from 'convex/values';
import { internalMutation, internalQuery } from './_generated/server';
import { currentPasses, isSubscriber } from './lib/access';

export const uploadUrl = internalMutation({
  args: {},
  returns: v.string(),
  handler: (ctx) => ctx.storage.generateUploadUrl(),
});

export const worker = internalQuery({
  args: { userId: v.string() },
  returns: v.union(v.null(), v.object({ file: v.id('_storage'), pass: v.union(v.string(), v.null()) })),
  handler: async (ctx, { userId }) => {
    const deleted = await ctx.db
      .query('deleted_users')
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .first();
    if (deleted) return null;
    const file = ctx.db.system.normalizeId('_storage', process.env.MCP_WORKER_ID ?? '');
    if (!file) throw new Error('MCP worker is not configured');
    if (!(await isSubscriber(ctx, userId))) return { file, pass: null };
    const passes = await currentPasses(ctx);
    if (!passes) throw new Error('Access pass unavailable');
    return { file, pass: passes.current };
  },
});
