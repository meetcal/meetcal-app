import * as Effect from 'effect/Effect';
import { DAY_MS } from './lib/dates';
import { readAll } from './lib/boundedRead';
import { v } from 'convex/values';
import { internal } from './_generated/api';
import { internalAction, internalMutation, internalQuery, mutation, type ActionCtx, type MutationCtx } from './_generated/server';
import type { Id } from './_generated/dataModel';
import { attempting, runHandler } from './lib/effects';
import { sendEmail, sentOrRescheduled } from './lib/email';
import { checkMeetSubmission, deleteMeetSubmission, FILE_ALREADY_SUBMITTED_CODE, FILE_NOT_UPLOADED_CODE, MAX_MEET_SUBMISSION_FILE_BYTES, MAX_MEET_SUBMISSION_FILES, MAX_MEET_SUBMISSION_UPLOAD_URLS_PER_DAY, MAX_MEET_SUBMISSIONS_PER_DAY, MEET_SUBMISSION_CLEANUP_BATCH, MEET_SUBMISSION_RETENTION_MS, type MeetSubmissionEmailContent, ORPHAN_UPLOAD_MS, renderMeetSubmissionEmail } from './lib/meetSubmissions';
import { requireUserId } from './lib/access';
import { apiError } from './lib/validation';

async function countSince(
  ctx: MutationCtx,
  table: 'meet_submissions' | 'meet_submission_upload_urls',
  userId: string,
  since: number,
  limit: number,
): Promise<number> {
  const rows = await ctx.db
    .query(table)
    .withIndex('by_userId_and_createdAt', (q) => q.eq('userId', userId).gt('createdAt', since))
    .take(limit);
  return rows.length;
}

async function requireSubmissionsLeft(ctx: MutationCtx, userId: string, now: number): Promise<void> {
  if ((await countSince(ctx, 'meet_submissions', userId, now - DAY_MS, MAX_MEET_SUBMISSIONS_PER_DAY)) >= MAX_MEET_SUBMISSIONS_PER_DAY) {
    throw apiError(429, `at most ${MAX_MEET_SUBMISSIONS_PER_DAY} meet submissions a day`, { max: MAX_MEET_SUBMISSIONS_PER_DAY });
  }
}

export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx): Promise<{ uploadUrl: string }> => {
    const userId = await requireUserId(ctx);
    const now = Date.now();
    await requireSubmissionsLeft(ctx, userId, now);
    const urls = await countSince(ctx, 'meet_submission_upload_urls', userId, now - DAY_MS, MAX_MEET_SUBMISSION_UPLOAD_URLS_PER_DAY);
    if (urls >= MAX_MEET_SUBMISSION_UPLOAD_URLS_PER_DAY) {
      throw apiError(429, `at most ${MAX_MEET_SUBMISSION_UPLOAD_URLS_PER_DAY} uploads a day`, { max: MAX_MEET_SUBMISSION_UPLOAD_URLS_PER_DAY });
    }
    await ctx.db.insert('meet_submission_upload_urls', { userId, createdAt: now });
    return { uploadUrl: await ctx.storage.generateUploadUrl() };
  },
});

export const submit = mutation({
  args: {
    meetName: v.string(),
    startDate: v.string(),
    endDate: v.optional(v.union(v.string(), v.null())),
    contactEmail: v.optional(v.union(v.string(), v.null())),
    files: v.array(v.object({ storageId: v.string(), name: v.string() })),
  },
  handler: async (ctx, args): Promise<{ submitted: true }> => {
    const checked = checkMeetSubmission(args);
    const userId = await requireUserId(ctx);
    const now = Date.now();
    const files: { storageId: Id<'_storage'>; name: string; size: number }[] = [];
    for (const file of checked.files) {
      const storageId = ctx.db.system.normalizeId('_storage', file.storageId);
      const stored = storageId === null || storageId === process.env.MCP_WORKER_ID ? null : await ctx.db.system.get('_storage', storageId);
      if (storageId === null || stored === null) throw apiError(400, `file not uploaded: ${file.name}`, { code: FILE_NOT_UPLOADED_CODE });
      if (stored.size > MAX_MEET_SUBMISSION_FILE_BYTES) {
        throw apiError(413, `file is larger than 20 MB: ${file.name}`, { max: MAX_MEET_SUBMISSION_FILE_BYTES });
      }
      const claimed = await ctx.db
        .query('meet_submission_files')
        .withIndex('by_storageId', (q) => q.eq('storageId', storageId))
        .first();
      if (claimed) throw apiError(400, `file already submitted: ${file.name}`, { code: FILE_ALREADY_SUBMITTED_CODE });
      files.push({ storageId, name: file.name, size: stored.size });
    }
    await requireSubmissionsLeft(ctx, userId, now);
    const submissionId = await ctx.db.insert('meet_submissions', {
      userId,
      contactEmail: checked.contactEmail,
      meetName: checked.meetName,
      startDate: checked.startDate,
      endDate: checked.endDate,
      createdAt: now,
    });
    for (const file of files) await ctx.db.insert('meet_submission_files', { submissionId, ...file });
    await ctx.scheduler.runAfter(0, internal.meetSubmissions.email, { submissionId, attempt: 0 });
    return { submitted: true };
  },
});

export const emailContent = internalQuery({
  args: { submissionId: v.id('meet_submissions') },
  handler: async (ctx, { submissionId }): Promise<(MeetSubmissionEmailContent & { emailedAt?: number }) | null> => {
    const submission = await ctx.db.get(submissionId);
    if (!submission) return null;
    const rows = await readAll(
      ctx.db
        .query('meet_submission_files')
        .withIndex('by_submissionId', (q) => q.eq('submissionId', submissionId)),
      MAX_MEET_SUBMISSION_FILES,
      'files of one submission',
    );
    const files = [];
    for (const row of rows) files.push({ name: row.name, size: row.size, url: await ctx.storage.getUrl(row.storageId) });
    const { meetName, startDate, endDate, contactEmail, userId, createdAt, emailedAt } = submission;
    return { meetName, startDate, endDate, contactEmail, userId, createdAt, emailedAt, files };
  },
});

export const markEmailed = internalMutation({
  args: { submissionId: v.id('meet_submissions'), emailedAt: v.number() },
  handler: async (ctx, { submissionId, emailedAt }) => {
    if (await ctx.db.get(submissionId)) await ctx.db.patch(submissionId, { emailedAt });
  },
});

const emailSubmission = Effect.fnUntraced(function* (ctx: ActionCtx, { submissionId, attempt }: { submissionId: Id<'meet_submissions'>; attempt: number }) {
  const to = process.env.MEET_SUBMISSION_EMAIL;
  if (!to) {
    console.warn(`meet submission ${submissionId}: MEET_SUBMISSION_EMAIL is not set, so it was not emailed`);
    return;
  }
  const content = yield* attempting(() => ctx.runQuery(internal.meetSubmissions.emailContent, { submissionId }));
  if (!content || content.emailedAt !== undefined) return;
  const { subject, html } = renderMeetSubmissionEmail(content);
  const sent = yield* sentOrRescheduled({
    of: `meet submission ${submissionId}`,
    attempt,
    send: () => sendEmail(to, subject, html, { replyTo: content.contactEmail }),
    retryAfter: (delay) => ctx.scheduler.runAfter(delay, internal.meetSubmissions.email, { submissionId, attempt: attempt + 1 }),
  });
  if (sent) yield* attempting(() => ctx.runMutation(internal.meetSubmissions.markEmailed, { submissionId, emailedAt: Date.now() }));
});

export const email = internalAction({
  args: { submissionId: v.id('meet_submissions'), attempt: v.number() },
  handler: (ctx, args): Promise<void> => runHandler(emailSubmission(ctx, args)),
});

async function cleanupPass(ctx: MutationCtx, now: number, after: number | null) {
  const expired = await ctx.db
    .query('meet_submissions')
    .withIndex('by_createdAt', (q) => q.lt('createdAt', now - MEET_SUBMISSION_RETENTION_MS))
    .take(MEET_SUBMISSION_CLEANUP_BATCH);
  for (const submission of expired) await deleteMeetSubmission(ctx, submission._id);

  const urls = await ctx.db
    .query('meet_submission_upload_urls')
    .withIndex('by_createdAt', (q) => q.lt('createdAt', now - DAY_MS))
    .take(MEET_SUBMISSION_CLEANUP_BATCH);
  for (const row of urls) await ctx.db.delete(row._id);

  const cutoff = now - ORPHAN_UPLOAD_MS;
  const stored = await ctx.db.system
    .query('_storage')
    .withIndex('by_creation_time', (q) => (after === null ? q.lt('_creationTime', cutoff) : q.gt('_creationTime', after).lt('_creationTime', cutoff)))
    .take(MEET_SUBMISSION_CLEANUP_BATCH);
  let orphans = 0;
  for (const file of stored) {
    if (file._id === process.env.MCP_WORKER_ID) continue;
    const listed = await ctx.db
      .query('meet_submission_files')
      .withIndex('by_storageId', (q) => q.eq('storageId', file._id))
      .first();
    if (listed) continue;
    await ctx.storage.delete(file._id);
    orphans += 1;
  }

  const more = [expired, urls, stored].some((rows) => rows.length === MEET_SUBMISSION_CLEANUP_BATCH);
  const last = stored[stored.length - 1];
  if (more) await ctx.scheduler.runAfter(0, internal.meetSubmissions.cleanupFrom, { now, after: last ? last._creationTime : after });
  return { submissions: expired.length, uploadUrls: urls.length, orphans, more };
}

export const cleanup = internalMutation({
  args: {},
  handler: async (ctx) => await cleanupPass(ctx, Date.now(), null),
});

export const cleanupFrom = internalMutation({
  args: { now: v.number(), after: v.union(v.number(), v.null()) },
  handler: async (ctx, { now, after }) => await cleanupPass(ctx, now, after),
});
