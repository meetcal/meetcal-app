import { v } from 'convex/values';
import { internal } from './_generated/api';
import { internalAction } from './_generated/server';
import { sentOrRescheduled } from './lib/email';
import { runHandler } from './lib/effects';
import { unsubscribeEmails } from './lib/oneSignalUsers';

export const stopMarketingEmail = internalAction({
  args: { userId: v.string(), attempt: v.number() },
  handler: async (ctx, { userId, attempt }): Promise<void> => {
    if (!(await ctx.runQuery(internal.ageGroups.isMinor, { userId }))) return;
    await runHandler(
      sentOrRescheduled({
        of: 'stopping marketing email for a minor',
        attempt,
        send: () => unsubscribeEmails(userId),
        retryAfter: (delay) => ctx.scheduler.runAfter(delay, internal.minorEmail.stopMarketingEmail, { userId, attempt: attempt + 1 }),
      }),
    );
  },
});
