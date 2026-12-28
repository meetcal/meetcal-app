import { v } from 'convex/values';
import { mutation, query } from './_generated/server';
import { requireUserId } from './lib/access';
import { POLICY_EFFECTIVE_DATES, policyVersionsAt } from './lib/policies';
import { apiError } from './lib/validation';

// oxlint-disable-next-line convex/require-args-validator -- the app keeps an acceptance until it is recorded, and a validator's refusal reaches it as a bare Server Error it would retry forever
export const record = mutation({
  handler: async (ctx, args: Record<string, unknown>) => {
    const { acceptedAt } = args;
    if (typeof acceptedAt !== 'number' || !Number.isFinite(acceptedAt) || acceptedAt <= 0) throw apiError(400, 'acceptedAt must be a time in milliseconds');
    const userId = await requireUserId(ctx);
    const recordedAt = Date.now();
    const time = Math.min(acceptedAt, recordedAt);
    const versions = policyVersionsAt(time);
    const accepted = await ctx.db
      .query('policy_acceptances')
      .withIndex('by_userId_and_versions', (q) => q.eq('userId', userId).eq('termsVersion', versions.termsVersion).eq('privacyVersion', versions.privacyVersion))
      .first();
    if (!accepted) await ctx.db.insert('policy_acceptances', { userId, acceptedAt: time, recordedAt, ...versions });
    return { terms_version: versions.termsVersion, privacy_version: versions.privacyVersion, accepted_at: accepted?.acceptedAt ?? time };
  },
});

export const isDue = query({
  args: { accountCreatedAt: v.number() },
  returns: v.object({ due: v.boolean() }),
  handler: async (ctx, { accountCreatedAt }) => {
    const userId = await requireUserId(ctx);
    if (accountCreatedAt < Date.parse(POLICY_EFFECTIVE_DATES.terms[0])) return { due: false };
    const accepted = await ctx.db
      .query('policy_acceptances')
      .withIndex('by_userId_and_versions', (q) => q.eq('userId', userId))
      .first();
    return { due: accepted === null };
  },
});
