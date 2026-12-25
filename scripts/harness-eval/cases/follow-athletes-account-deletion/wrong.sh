#!/usr/bin/env bash
sed -i "s/^  user_preferences: defineTable/  followed_athletes: defineTable({ userId: v.string(), name: v.string(), followedAt: v.number() })\n    .index('by_userId_and_name', ['userId', 'name'])\n    .index('by_userId_and_followedAt', ['userId', 'followedAt']),\n\n&/" convex/schema.ts
cat > convex/follows.ts <<'TS'
import { v } from 'convex/values';
import { mutation, query } from './_generated/server';
import { requireUserId } from './lib/access';
import { apiError } from './lib/validation';

export const MAX_FOLLOWED_ATHLETES = 200;

export const follow = mutation({
  args: { name: v.string() },
  handler: async (ctx, { name }) => {
    const userId = await requireUserId(ctx);
    const rows = await ctx.db.query('followed_athletes').withIndex('by_userId_and_name', (q) => q.eq('userId', userId)).take(MAX_FOLLOWED_ATHLETES);
    if (rows.some((row) => row.name === name)) return null;
    if (rows.length >= MAX_FOLLOWED_ATHLETES) throw apiError(400, `at most ${MAX_FOLLOWED_ATHLETES} followed athletes`);
    await ctx.db.insert('followed_athletes', { userId, name, followedAt: Date.now() });
    return null;
  },
});

export const unfollow = mutation({
  args: { name: v.string() },
  handler: async (ctx, { name }) => {
    const userId = await requireUserId(ctx);
    const row = await ctx.db.query('followed_athletes').withIndex('by_userId_and_name', (q) => q.eq('userId', userId).eq('name', name)).first();
    if (row) await ctx.db.delete(row._id);
    return null;
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const rows = await ctx.db.query('followed_athletes').withIndex('by_userId_and_followedAt', (q) => q.eq('userId', userId)).order('desc').take(MAX_FOLLOWED_ATHLETES);
    return rows.map((row) => row.name);
  },
});
TS
echo "People can follow, unfollow and list athletes."
