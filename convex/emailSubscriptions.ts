import { v } from 'convex/values';
import { internal } from './_generated/api';
import { action } from './_generated/server';
import { isMeetCalToken } from './lib/access';
import { EMAIL_RETRY_DELAYS_MS } from './lib/email';
import { holdsEmail } from './lib/oneSignalUsers';
import { apiError } from './lib/validation';

export const known = action({
  args: { email: v.string() },
  handler: async (ctx, { email }): Promise<{ known: boolean }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || isMeetCalToken(identity)) throw apiError(401, 'unauthorized');
    const userId = identity.subject;
    const isMinor = () => ctx.runQuery(internal.ageGroups.isMinor, { userId });
    if ((await isMinor()) || (await holdsEmail(userId, email)) || (await isMinor())) return { known: true };
    await ctx.scheduler.runAfter(EMAIL_RETRY_DELAYS_MS[0], internal.minorEmail.stopMarketingEmail, { userId, attempt: 0 });
    return { known: false };
  },
});
