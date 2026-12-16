import { isStringList } from './lib/json';
import { readAll } from './lib/boundedRead';
import { v } from 'convex/values';
import { internal } from './_generated/api';
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import type { Doc } from './_generated/dataModel';
import { requireUserId } from './lib/access';
import { deleteMeetSubmission } from './lib/meetSubmissions';
import { compareCollated } from './lib/sort';
import { apiError, isValidIsoDate, requireNonEmpty } from './lib/validation';

export const MAX_SAVED_SESSION_ID_LEN = 256;
export const MAX_SAVED_SESSION_MEET_LEN = 256;
export const MAX_SAVED_SESSION_FIELD_LEN = 64;
export const MAX_SAVED_SESSION_NOTES_LEN = 2000;
export const MAX_SAVED_SESSION_ATHLETE_NAME_LEN = 128;
export const MAX_SAVED_SESSION_ATHLETE_NAMES = 64;
export const MAX_SAVED_SESSIONS_PER_USER = 500;
export const USER_SAVED_SESSIONS_MAX = 2 * MAX_SAVED_SESSIONS_PER_USER;
export const MAX_SAVED_SESSION_DEVICE_LEN = 64;
export const SAVED_SESSION_WRITE_ORDER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SAVED_SESSION_WRITE_ORDER_PRUNE_BATCH = 32;

export { requireUserId };

type RawArgs = Record<string, unknown>;

function optionalString(args: RawArgs, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw apiError(400, `${key} must be a string`);
  return value;
}

function requiredString(args: RawArgs, key: string): string {
  const value = optionalString(args, key);
  if (value === undefined) throw apiError(400, `${key} is required`);
  return value;
}

function requiredNumber(args: RawArgs, key: string): number {
  const value = args[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw apiError(400, `${key} must be a number`);
  return value;
}

function optionalStringArray(args: RawArgs, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!isStringList(value)) throw apiError(400, `${key} must be a list of strings`);
  return value;
}

export interface WriteRevision {
  device: string;
  rev: number;
}

export function optionalWriteRevision(args: RawArgs): WriteRevision | undefined {
  const device = optionalString(args, 'device');
  const rev = args.rev === null ? undefined : args.rev;
  if (device === undefined && rev === undefined) return undefined;
  if (device === undefined || rev === undefined) throw apiError(400, 'device and rev must be sent together');
  if (device.trim() === '') throw apiError(400, 'device is required');
  requireMaxLen('device too long', device, MAX_SAVED_SESSION_DEVICE_LEN);
  if (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 1) {
    throw apiError(400, 'rev must be a whole number from 1');
  }
  return { device, rev };
}

const START_TIME = /^(?:(?:0?[1-9]|1[0-2]):[0-5]\d(?::[0-5]\d)?\s*(?:AM|PM)|(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)$/i;

export function requireSavedSessionWhen(sessionNumber: number, date: string | undefined, startTime: string | undefined): void {
  if (!Number.isInteger(sessionNumber) || sessionNumber < 1) {
    throw apiError(400, 'session_number must be a whole number from 1');
  }
  if (date !== undefined && /\d/.test(date) && !isValidIsoDate(date)) {
    throw apiError(400, 'date must be a valid YYYY-MM-DD date');
  }
  if (startTime !== undefined && startTime.trim() !== '' && !START_TIME.test(startTime.trim())) {
    throw apiError(400, 'start_time must be a time such as 9:00 AM or 09:00');
  }
}

function requireMaxLen(what: string, value: string | undefined, max: number): void {
  if (value !== undefined && Array.from(value).length > max) {
    throw apiError(400, what, { max });
  }
}

async function savedSessionRows(ctx: QueryCtx, userId: string, sessionId: string) {
  return await ctx.db
    .query('saved_sessions')
    .withIndex('by_sessionId_and_userId', (q) => q.eq('sessionId', sessionId).eq('userId', userId))
    .take(MAX_SAVED_SESSIONS_PER_USER);
}

async function sessionRevision(ctx: QueryCtx, userId: string, sessionId: string, device: string) {
  return await ctx.db
    .query('saved_session_revisions')
    .withIndex('by_userId_and_sessionId_and_device', (q) =>
      q.eq('userId', userId).eq('sessionId', sessionId).eq('device', device),
    )
    .first();
}

async function resetMarker(ctx: QueryCtx, userId: string, device: string, meet: string | null) {
  return await ctx.db
    .query('saved_session_resets')
    .withIndex('by_userId_and_device_and_meet', (q) => q.eq('userId', userId).eq('device', device).eq('meet', meet))
    .first();
}

async function isSuperseded(
  ctx: QueryCtx,
  userId: string,
  sessionId: string,
  meets: readonly string[],
  revision: WriteRevision,
): Promise<boolean> {
  const own = await sessionRevision(ctx, userId, sessionId, revision.device);
  if (own && own.rev >= revision.rev) return true;
  for (const meet of [...new Set(meets), null]) {
    const marker = await resetMarker(ctx, userId, revision.device, meet);
    if (marker && marker.rev > revision.rev) return true;
  }
  return false;
}

async function rememberSessionRevision(
  ctx: MutationCtx,
  userId: string,
  sessionId: string,
  revision: WriteRevision,
  now: number,
): Promise<void> {
  const existing = await sessionRevision(ctx, userId, sessionId, revision.device);
  if (existing) await ctx.db.patch(existing._id, { rev: Math.max(existing.rev, revision.rev), updatedAt: now });
  else await ctx.db.insert('saved_session_revisions', { userId, sessionId, ...revision, updatedAt: now });
}

async function rememberReset(
  ctx: MutationCtx,
  userId: string,
  meet: string | null,
  revision: WriteRevision,
  now: number,
): Promise<void> {
  const existing = await resetMarker(ctx, userId, revision.device, meet);
  if (existing) await ctx.db.patch(existing._id, { rev: Math.max(existing.rev, revision.rev), updatedAt: now });
  else await ctx.db.insert('saved_session_resets', { userId, meet, ...revision, updatedAt: now });
}

async function pruneWriteOrder(ctx: MutationCtx, userId: string, now: number): Promise<void> {
  const cutoff = now - SAVED_SESSION_WRITE_ORDER_TTL_MS;
  const revisions = await ctx.db
    .query('saved_session_revisions')
    .withIndex('by_userId_and_updatedAt', (q) => q.eq('userId', userId).lt('updatedAt', cutoff))
    .take(SAVED_SESSION_WRITE_ORDER_PRUNE_BATCH);
  for (const row of revisions) await ctx.db.delete(row._id);
  const markers = await ctx.db
    .query('saved_session_resets')
    .withIndex('by_userId_and_updatedAt', (q) => q.eq('userId', userId).lt('updatedAt', cutoff))
    .take(SAVED_SESSION_WRITE_ORDER_PRUNE_BATCH);
  for (const row of markers) await ctx.db.delete(row._id);
}

function toApiSavedSession(row: Doc<'saved_sessions'>) {
  return {
    session_id: row.sessionId,
    meet: row.meet,
    session_number: row.sessionNumber,
    platform: row.platform,
    weight_class: row.weightClass ?? null,
    start_time: row.startTime ?? null,
    date: row.date ?? null,
    notes: row.notes ?? null,
    athlete_names: row.athleteNames ?? [],
    updated_at: row.updatedAt,
  };
}

export function newestRowPerSession<T extends { sessionId: string; updatedAt: number }>(rows: T[]): T[] {
  const newest = new Map<string, T>();
  for (const row of rows) {
    const kept = newest.get(row.sessionId);
    if (kept === undefined || row.updatedAt > kept.updatedAt) newest.set(row.sessionId, row);
  }
  return [...newest.values()];
}

export const savedSessions = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const rows = newestRowPerSession(
      await readAll(
        ctx.db
          .query('saved_sessions')
          .withIndex('by_userId', (q) => q.eq('userId', userId)),
        USER_SAVED_SESSIONS_MAX,
        'saved sessions of one user',
      ),
    );
    rows.sort(
      (a, b) =>
        compareCollated(a.meet, b.meet) ||
        (a.date === undefined ? (b.date === undefined ? 0 : 1) : b.date === undefined ? -1 : compareCollated(a.date, b.date)) ||
        a.sessionNumber - b.sessionNumber ||
        compareCollated(a.platform, b.platform),
    );
    return { sessions: rows.map(toApiSavedSession) };
  },
});

// oxlint-disable-next-line convex/require-args-validator -- the outbox drops a write this handler refuses, but a validator's refusal reaches the app as a bare Server Error it would retry forever
export const putSavedSession = mutation({
  handler: async (ctx, args: RawArgs) => {
    const sessionId = requiredString(args, 'sessionId');
    const body = {
      meet: requiredString(args, 'meet'),
      session_number: requiredNumber(args, 'session_number'),
      platform: requiredString(args, 'platform'),
      weight_class: optionalString(args, 'weight_class'),
      start_time: optionalString(args, 'start_time'),
      date: optionalString(args, 'date'),
      notes: optionalString(args, 'notes'),
      athlete_names: optionalStringArray(args, 'athlete_names'),
    };
    if (sessionId.trim() === '') throw apiError(400, 'session_id is required');
    requireNonEmpty('meet', body.meet);
    requireNonEmpty('platform', body.platform);
    requireMaxLen('session_id too long', sessionId, MAX_SAVED_SESSION_ID_LEN);
    requireMaxLen('meet too long', body.meet, MAX_SAVED_SESSION_MEET_LEN);
    requireMaxLen('platform too long', body.platform, MAX_SAVED_SESSION_FIELD_LEN);
    requireMaxLen('weight_class too long', body.weight_class, MAX_SAVED_SESSION_FIELD_LEN);
    requireMaxLen('start_time too long', body.start_time, MAX_SAVED_SESSION_FIELD_LEN);
    requireMaxLen('date too long', body.date, MAX_SAVED_SESSION_FIELD_LEN);
    requireMaxLen('notes too long', body.notes, MAX_SAVED_SESSION_NOTES_LEN);
    requireSavedSessionWhen(body.session_number, body.date, body.start_time);
    const athleteNames = body.athlete_names ?? [];
    if (athleteNames.length > MAX_SAVED_SESSION_ATHLETE_NAMES) {
      throw apiError(400, 'too many athlete_names', { max: MAX_SAVED_SESSION_ATHLETE_NAMES });
    }
    for (const name of athleteNames) {
      requireMaxLen('athlete_names entry too long', name, MAX_SAVED_SESSION_ATHLETE_NAME_LEN);
    }
    const revision = optionalWriteRevision(args);

    const userId = await requireUserId(ctx);
    const now = Date.now();
    const rows = await savedSessionRows(ctx, userId, sessionId);
    if (revision && (await isSuperseded(ctx, userId, sessionId, [body.meet], revision))) {
      return { session_id: sessionId, updated_at: rows[0]?.updatedAt ?? now, superseded: true };
    }
    const [existing, ...duplicates] = rows;
    for (const duplicate of duplicates) await ctx.db.delete(duplicate._id);
    if (!existing) {
      const count = (
        await ctx.db
          .query('saved_sessions')
          .withIndex('by_userId', (q) => q.eq('userId', userId))
          .take(MAX_SAVED_SESSIONS_PER_USER)
      ).length;
      if (count >= MAX_SAVED_SESSIONS_PER_USER) {
        throw apiError(400, 'too many saved sessions', { max: MAX_SAVED_SESSIONS_PER_USER });
      }
    }
    const row = {
      userId,
      sessionId,
      meet: body.meet,
      sessionNumber: body.session_number,
      platform: body.platform,
      weightClass: body.weight_class,
      startTime: body.start_time,
      notes: body.notes,
      athleteNames,
      date: body.date,
      updatedAt: now,
    };
    if (existing) await ctx.db.replace(existing._id, row);
    else await ctx.db.insert('saved_sessions', row);
    if (revision) {
      await rememberSessionRevision(ctx, userId, sessionId, revision, now);
      await pruneWriteOrder(ctx, userId, now);
    }
    return { session_id: sessionId, updated_at: row.updatedAt };
  },
});

// oxlint-disable-next-line convex/require-args-validator -- the outbox drops a write this handler refuses, but a validator's refusal reaches the app as a bare Server Error it would retry forever
export const deleteSavedSession = mutation({
  handler: async (ctx, args: RawArgs) => {
    const sessionId = requiredString(args, 'sessionId');
    const revision = optionalWriteRevision(args);
    const userId = await requireUserId(ctx);
    const rows = await savedSessionRows(ctx, userId, sessionId);
    if (revision) {
      const meets = rows.map((row) => row.meet);
      if (await isSuperseded(ctx, userId, sessionId, meets, revision)) return { deleted: false, superseded: true };
    }
    for (const row of rows) await ctx.db.delete(row._id);
    if (revision) {
      const now = Date.now();
      await rememberSessionRevision(ctx, userId, sessionId, revision, now);
      await pruneWriteOrder(ctx, userId, now);
    }
    return { deleted: rows.length > 0 };
  },
});

// oxlint-disable-next-line convex/require-args-validator -- the outbox drops a write this handler refuses, but a validator's refusal reaches the app as a bare Server Error it would retry forever
export const deleteSavedSessions = mutation({
  handler: async (ctx, args: RawArgs) => {
    const meet = optionalString(args, 'meet');
    const revision = optionalWriteRevision(args);
    const userId = await requireUserId(ctx);
    const newerResets = new Map<string | null, number>();
    if (revision) {
      const markers = await ctx.db
        .query('saved_session_resets')
        .withIndex('by_userId_and_device_and_meet', (q) => q.eq('userId', userId).eq('device', revision.device))
        .take(MAX_SAVED_SESSIONS_PER_USER);
      for (const marker of markers) {
        if (marker.rev >= revision.rev) newerResets.set(marker.meet, marker.rev);
      }
      if (newerResets.has(meet ?? null) || newerResets.has(null)) return { deleted_count: 0 };
    }
    const inScope = (
      await readAll(
        ctx.db
          .query('saved_sessions')
          .withIndex('by_userId', (q) => q.eq('userId', userId)),
        USER_SAVED_SESSIONS_MAX,
        'saved sessions of one user',
      )
    ).filter((row) => (meet === undefined || row.meet === meet) && !newerResets.has(row.meet));
    const rows: Doc<'saved_sessions'>[] = [];
    for (const row of inScope) {
      const own = revision ? await sessionRevision(ctx, userId, row.sessionId, revision.device) : null;
      if (revision && own && own.rev > revision.rev) continue;
      rows.push(row);
    }
    await Promise.all(rows.map((row) => ctx.db.delete(row._id)));
    if (revision) {
      const now = Date.now();
      await rememberReset(ctx, userId, meet ?? null, revision, now);
      await pruneWriteOrder(ctx, userId, now);
    }
    return { deleted_count: rows.length };
  },
});

export const preferences = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const row = await ctx.db
      .query('user_preferences')
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .first();
    return { auto_unsave_started_sessions: row?.autoUnsaveStartedSessions ?? false };
  },
});

// oxlint-disable-next-line convex/require-args-validator -- the outbox drops a write this handler refuses, but a validator's refusal reaches the app as a bare Server Error it would retry forever
export const setAutoUnsave = mutation({
  handler: async (ctx, args: RawArgs) => {
    const enabled = args.enabled;
    if (typeof enabled !== 'boolean') throw apiError(400, 'enabled must be true or false');
    const userId = await requireUserId(ctx);
    const existing = await ctx.db
      .query('user_preferences')
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .first();
    const row = { userId, autoUnsaveStartedSessions: enabled, updatedAt: Date.now() };
    if (existing) await ctx.db.replace(existing._id, row);
    else await ctx.db.insert('user_preferences', row);
    return { auto_unsave_started_sessions: enabled };
  },
});

export const USER_DATA_DELETE_BATCH = 500;
export const MEET_SUBMISSION_DELETE_BATCH = 50;

export const deleteUserData = internalMutation({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    if (userId.trim() === '') throw new Error('userId is required');
    const tombstone = await ctx.db
      .query('deleted_users')
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .first();
    if (!tombstone) await ctx.db.insert('deleted_users', { userId, deletedAt: Date.now() });
    const batches = await Promise.all([
      ctx.db.query('saved_sessions').withIndex('by_userId', (q) => q.eq('userId', userId)).take(USER_DATA_DELETE_BATCH),
      ctx.db.query('user_preferences').withIndex('by_userId', (q) => q.eq('userId', userId)).take(USER_DATA_DELETE_BATCH),
      ctx.db.query('saved_session_revisions').withIndex('by_userId_and_updatedAt', (q) => q.eq('userId', userId)).take(USER_DATA_DELETE_BATCH),
      ctx.db.query('saved_session_resets').withIndex('by_userId_and_updatedAt', (q) => q.eq('userId', userId)).take(USER_DATA_DELETE_BATCH),
      ctx.db.query('entitlements').withIndex('by_userId', (q) => q.eq('userId', userId)).take(USER_DATA_DELETE_BATCH),
      ctx.db.query('entitlement_syncs').withIndex('by_userId', (q) => q.eq('userId', userId)).take(USER_DATA_DELETE_BATCH),
      ctx.db.query('api_tokens').withIndex('by_userId', (q) => q.eq('userId', userId)).take(USER_DATA_DELETE_BATCH),
      ctx.db.query('meet_submission_upload_urls').withIndex('by_userId_and_createdAt', (q) => q.eq('userId', userId)).take(USER_DATA_DELETE_BATCH),
      ctx.db.query('schedule_drafts').withIndex('by_userId_and_updatedAt', (q) => q.eq('userId', userId)).take(USER_DATA_DELETE_BATCH),
      ctx.db.query('schedule_publications').withIndex('by_userId_and_createdAt', (q) => q.eq('userId', userId)).take(USER_DATA_DELETE_BATCH),
      ctx.db.query('meet_organizers').withIndex('by_userId', (q) => q.eq('userId', userId)).take(USER_DATA_DELETE_BATCH),
      ctx.db.query('connector_grants').withIndex('by_userId', (q) => q.eq('userId', userId)).take(USER_DATA_DELETE_BATCH),
    ]);
    for (const rows of batches) for (const row of rows) await ctx.db.delete(row._id);
    const submissions = await ctx.db
      .query('meet_submissions')
      .withIndex('by_userId_and_createdAt', (q) => q.eq('userId', userId))
      .take(MEET_SUBMISSION_DELETE_BATCH);
    for (const submission of submissions) await deleteMeetSubmission(ctx, submission._id);
    const more = batches.some((rows) => rows.length === USER_DATA_DELETE_BATCH) || submissions.length === MEET_SUBMISSION_DELETE_BATCH;
    if (more) await ctx.scheduler.runAfter(0, internal.users.deleteUserData, { userId });
    const [sessions, preferences, revisions, resets, entitlements, entitlementSyncs, apiTokens, meetSubmissionUploadUrls, scheduleDrafts, schedulePublications, meetOrganizers] = batches.map((rows) => rows.length);
    return {
      sessions,
      preferences,
      revisions,
      resets,
      entitlements,
      entitlementSyncs,
      apiTokens,
      meetSubmissions: submissions.length,
      meetSubmissionUploadUrls,
      scheduleDrafts,
      schedulePublications,
      meetOrganizers,
      more,
    };
  },
});
