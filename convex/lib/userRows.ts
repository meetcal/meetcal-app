import type { MutationCtx } from '../_generated/server';
import type { Id, TableNames } from '../_generated/dataModel';

type RowsOfUser = (ctx: MutationCtx, userId: string) => { take(limit: number): Promise<{ _id: Id<TableNames> }[]> };

export const USER_ROWS = {
  saved_sessions: (ctx, userId) => ctx.db.query('saved_sessions').withIndex('by_userId', (q) => q.eq('userId', userId)),
  user_preferences: (ctx, userId) => ctx.db.query('user_preferences').withIndex('by_userId', (q) => q.eq('userId', userId)),
  policy_acceptances: (ctx, userId) => ctx.db.query('policy_acceptances').withIndex('by_userId_and_versions', (q) => q.eq('userId', userId)),
  age_groups: (ctx, userId) => ctx.db.query('age_groups').withIndex('by_userId', (q) => q.eq('userId', userId)),
  saved_session_revisions: (ctx, userId) => ctx.db.query('saved_session_revisions').withIndex('by_userId_and_device_and_rev', (q) => q.eq('userId', userId)),
  saved_session_resets: (ctx, userId) => ctx.db.query('saved_session_resets').withIndex('by_userId_and_device_and_rev', (q) => q.eq('userId', userId)),
  entitlements: (ctx, userId) => ctx.db.query('entitlements').withIndex('by_userId', (q) => q.eq('userId', userId)),
  entitlement_syncs: (ctx, userId) => ctx.db.query('entitlement_syncs').withIndex('by_userId', (q) => q.eq('userId', userId)),
  api_tokens: (ctx, userId) => ctx.db.query('api_tokens').withIndex('by_userId', (q) => q.eq('userId', userId)),
  device_logins: (ctx, userId) => ctx.db.query('device_logins').withIndex('by_approvedBy', (q) => q.eq('approvedBy', userId)),
  connector_grants: (ctx, userId) => ctx.db.query('connector_grants').withIndex('by_userId', (q) => q.eq('userId', userId)),
  meet_submission_upload_urls: (ctx, userId) => ctx.db.query('meet_submission_upload_urls').withIndex('by_userId_and_createdAt', (q) => q.eq('userId', userId)),
  schedule_drafts: (ctx, userId) => ctx.db.query('schedule_drafts').withIndex('by_userId_and_updatedAt', (q) => q.eq('userId', userId)),
  schedule_publications: (ctx, userId) => ctx.db.query('schedule_publications').withIndex('by_userId_and_createdAt', (q) => q.eq('userId', userId)),
  meet_organizers: (ctx, userId) => ctx.db.query('meet_organizers').withIndex('by_userId', (q) => q.eq('userId', userId)),
  schedule_builder_loads: (ctx, userId) => ctx.db.query('schedule_builder_loads').withIndex('by_userId_and_loadedAt', (q) => q.eq('userId', userId)),
  schedule_builder_searches: (ctx, userId) => ctx.db.query('schedule_builder_searches').withIndex('by_userId_and_searchedAt', (q) => q.eq('userId', userId)),
} satisfies Partial<Record<TableNames, RowsOfUser>>;
