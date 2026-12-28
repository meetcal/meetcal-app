import { v } from 'convex/values';
import { action } from './_generated/server';
import { isMeetCalToken } from './lib/access';
import { holdsEmail } from './lib/oneSignalUsers';
import { apiError } from './lib/validation';

export const known = action({
  args: { email: v.string() },
  handler: async (ctx, { email }): Promise<{ known: boolean }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || isMeetCalToken(identity)) throw apiError(401, 'unauthorized');
    return { known: await holdsEmail(identity.subject, email) };
  },
});
