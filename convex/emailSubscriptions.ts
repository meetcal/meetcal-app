import { v } from 'convex/values';
import { internal } from './_generated/api';
import { action } from './_generated/server';
import { isMeetCalToken } from './lib/access';
import { holdsEmail } from './lib/oneSignalUsers';
import { apiError } from './lib/validation';

export const known = action({
  args: { email: v.string() },
  handler: async (ctx, { email }): Promise<{ known: boolean }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || isMeetCalToken(identity)) throw apiError(401, 'unauthorized');
    if (await ctx.runQuery(internal.ageGroups.isMinor, { userId: identity.subject })) return { known: true };
    return { known: await holdsEmail(identity.subject, email) };
  },
});
