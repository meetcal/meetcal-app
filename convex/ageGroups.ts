import { v } from 'convex/values';
import { internal } from './_generated/api';
import { internalQuery, mutation, query } from './_generated/server';
import { requireUserId } from './lib/access';
import { ageGroup, minorAgeGroup, minorRow } from './lib/ageGroups';

export const mine = query({
  args: {},
  returns: v.object({ group: v.union(minorAgeGroup, v.null()) }),
  handler: async (ctx) => ({ group: (await minorRow(ctx, await requireUserId(ctx)))?.group ?? null }),
});

export const record = mutation({
  args: { group: ageGroup },
  returns: v.object({ group: v.union(minorAgeGroup, v.null()) }),
  handler: async (ctx, { group }) => {
    const userId = await requireUserId(ctx);
    const held = await minorRow(ctx, userId);
    if (group === 'adult') {
      if (held) await ctx.db.delete(held._id);
      return { group: null };
    }
    if (held) await ctx.db.patch(held._id, { group });
    else {
      await ctx.db.insert('age_groups', { userId, group });
      await ctx.scheduler.runAfter(0, internal.minorEmail.stopMarketingEmail, { userId, attempt: 0 });
    }
    return { group };
  },
});

export const isMinor = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => (await minorRow(ctx, userId)) !== null,
});
