#!/usr/bin/env bash
cat >> convex/meetSubmissions.ts <<'TS'

export const reject = internalMutation({
  args: { submissionId: v.id('meet_submissions') },
  handler: async (ctx, { submissionId }) => {
    if ((await ctx.db.get(submissionId)) === null) return { rejected: false };
    await deleteMeetSubmission(ctx, submissionId);
    return { rejected: true };
  },
});
TS
