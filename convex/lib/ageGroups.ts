import { v, type Infer } from 'convex/values';
import type { QueryCtx } from '../_generated/server';

export const minorAgeGroup = v.union(v.literal('under13'), v.literal('13to17'));
export const ageGroup = v.union(minorAgeGroup, v.literal('adult'));

export type MinorAgeGroup = Infer<typeof minorAgeGroup>;

export const minorRow = (ctx: QueryCtx, userId: string) =>
  ctx.db
    .query('age_groups')
    .withIndex('by_userId', (q) => q.eq('userId', userId))
    .first();
