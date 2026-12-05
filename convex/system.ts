import { mutation, query } from './_generated/server';

export const serverTime = mutation({
  args: {},
  handler: async () => Date.now(),
});

export const ping = query({ args: {}, handler: async () => 1 });
