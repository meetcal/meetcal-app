import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { ConvexError, v } from 'convex/values';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { httpAction, internalAction, internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from './_generated/server';
import { writeBuiltSchedule } from './ingest/rosters';
import { requireUserId } from './lib/access';
import { DAY_MS } from './lib/dates';
import { attempting, computing, runHandler, thrownError, type AttemptFailed } from './lib/effects';
import { sendEmail, sentOrRescheduled } from './lib/email';
import { checkContactEmail } from './lib/meetSubmissions';
import { buildFromPublished } from './lib/scheduleBuilder';
import type { BuiltSchedule } from './lib/scheduleBuilderTypes';
import { unlistedRemovals, type RosterChanges } from './lib/scheduleRosterDiff';
import { baseVersionValidator, builderEditValidator, builderOptionsValidator, scheduleBaseValidator, type BuilderWork } from './lib/scheduleBuilderOptions';
import { meetByName } from './lib/meetData';
import { withoutSuppressedEdits } from './lib/suppression';
import {
  lockedEditProblem,
  MAX_PUBLISHES_PER_DAY,
  PENDING_PUBLICATION_DAYS,
  publishedSchedule,
  publishProblem,
  renderPublicationEmail,
  renderReviewPage,
  renderReviewResult,
  REVIEW_TOKEN_TTL_MS,
  reviewUrl,
  type ChangeNames,
  type PublicationStatus,
} from './lib/schedulePublishing';
import { randomHex, sha256Hex } from './lib/tokens';
import { apiError } from './lib/validation';
import { errorMessage } from './lib/errors';
import { isRecord } from './lib/json';
import { buildOn, checked, checkedDraft, checkedVersion, expectedDraftValidator, isPublished, previewHashOf, publishedMeetOf, REFRESH_BUILDER, requireMeet, sameWork, scheduleVersion, type BaseBuild } from './scheduleBuilder';

const USER_PUBLICATIONS_READ = 50;
const PENDING_LIST_MAX = 50;
const MEET_PUBLICATIONS_READ = 50;
const EXPIRE_BATCH = 100;

export const STALE_APPROVAL = "The meet's schedule changed after this one was made, so approving it would undo that change. Its publisher can open the builder again and republish.";
export const BASE_GONE = "This schedule was made on the meet's published schedule, which is no longer on MeetCal, so it can't be approved.";

export function stillListedProblem(names: readonly string[]): string {
  const who = names.length === 1 ? `${names.join('')} is` : `${names.slice(0, -1).join(', ')} and ${names.slice(-1).join('')} are`;
  return `${who} still on Sport80, and only athletes Sport80 no longer lists can be taken off the start list before the publisher organizes this meet.`;
}

type Decision = 'approve' | 'reject';
type DecisionResult = { status: PublicationStatus; message: string };

async function isOrganizer(ctx: QueryCtx, meet: string, userId: string): Promise<boolean> {
  const row = await ctx.db
    .query('meet_organizers')
    .withIndex('by_meet_and_userId', (q) => q.eq('meet', meet).eq('userId', userId))
    .first();
  return row !== null;
}

async function lastLiveAt(ctx: QueryCtx, meet: string): Promise<number | null> {
  const recent = await ctx.db
    .query('schedule_publications')
    .withIndex('by_meet_and_createdAt', (q) => q.eq('meet', meet))
    .order('desc')
    .take(MEET_PUBLICATIONS_READ);
  const wentLive = recent.filter((p) => p.status === 'live' || p.status === 'approved').map((p) => p.decidedAt ?? p.createdAt);
  return wentLive.length > 0 ? Math.max(...wentLive) : null;
}

async function hasSchedule(ctx: QueryCtx, meet: string): Promise<boolean> {
  return (
    (await ctx.db
      .query('session_schedule')
      .withIndex('by_meet', (q) => q.eq('meet', meet))
      .first()) !== null
  );
}

async function requireOpenMeet(ctx: QueryCtx, meet: string) {
  const row = await requireMeet(ctx, meet);
  if (row.status === 'completed') throw apiError(409, 'this meet is over, so its schedule can no longer be published');
  return row;
}

async function recentOfUser(ctx: QueryCtx, userId: string): Promise<Doc<'schedule_publications'>[]> {
  return ctx.db
    .query('schedule_publications')
    .withIndex('by_userId_and_createdAt', (q) => q.eq('userId', userId))
    .order('desc')
    .take(USER_PUBLICATIONS_READ);
}

const NO_SCHEDULE: BuiltSchedule = { athletes: 0, sessions: [], warnings: [] };

async function publicationsForMeet(ctx: QueryCtx, userId: string, meet: string) {
  return ctx.db
    .query('schedule_publications')
    .withIndex('by_userId_and_meet_and_createdAt', (q) => q.eq('userId', userId).eq('meet', meet))
    .order('desc')
    .take(USER_PUBLICATIONS_READ);
}

const namesOf = (changes: RosterChanges): ChangeNames => ({ added: changes.add.map((entrant) => entrant.name), removed: changes.remove.map((removal) => removal.name) });

type Review = { schedule: BuiltSchedule; changes: ChangeNames; problem: string | null };

async function reviewOf(ctx: QueryCtx, publication: Doc<'schedule_publications'>): Promise<Review> {
  const stored = { added: publication.added ?? [], removed: publication.removed ?? [] };
  const meet = await meetByName(ctx, publication.meet);
  if (!meet) return { schedule: NO_SCHEDULE, changes: stored, problem: 'This meet is no longer on MeetCal.' };
  if (publication.status !== 'pending') {
    const published = await publishedMeetOf(ctx, meet);
    return { schedule: published ? buildFromPublished(published.base, published.diff, publication.options) : NO_SCHEDULE, changes: stored, problem: null };
  }
  if (publication.base === 'published' && !(await isPublished(ctx, meet.name))) return { schedule: NO_SCHEDULE, changes: stored, problem: BASE_GONE };
  const version = await scheduleVersion(ctx, meet.name);
  if (isStale(publication, version)) return { schedule: NO_SCHEDULE, changes: stored, problem: STALE_APPROVAL };
  const built = await buildOn(ctx, meet, publication.base ?? 'entries', publication.options, publication.edits);
  const problem = await approvalProblem(built, publication);
  return problem ? { schedule: NO_SCHEDULE, changes: stored, problem } : { schedule: built.schedule, changes: namesOf(built.changes), problem };
}

const isStale = (publication: Pick<Doc<'schedule_publications'>, 'baseVersion'>, version: string | null) => (publication.baseVersion ?? null) !== version;

async function approvalProblem(built: BaseBuild, publication: Doc<'schedule_publications'>): Promise<string | null> {
  if (built.base === 'published') {
    const locked = lockedEditProblem(built.schedule.locked);
    if (locked) return locked;
    const stillListed = unlistedRemovals(built.schedule);
    if (stillListed.length > 0) return stillListedProblem(stillListed);
  }
  return publication.previewHash === await previewHashOf(built) ? null : 'The submitted preview can no longer be verified. Ask the publisher to review and submit the schedule again.';
}

async function writeBuild(ctx: MutationCtx, meet: string, built: BaseBuild, { options, edits, base, baseVersion }: BuilderWork): Promise<number> {
  return (await writeBuiltSchedule(ctx, meet, publishedSchedule(built.schedule), built.changes, { options, edits, base, baseVersion })).revision;
}

type Outcome = { status: 'live' | 'pending'; sessions: number; athletes: number; version: string | null };

async function answerAlreadyGiven(ctx: QueryCtx, [latest, before]: Doc<'schedule_publications'>[], sent: BuilderWork & { contactEmail?: string | null; expectedPublication?: string | null; previewHash?: string }): Promise<Outcome | null> {
  if (!latest || (latest.status !== 'live' && latest.status !== 'pending')) return null;
  const repeated = sent.expectedPublication === (before?._id ?? null) && sent.previewHash === latest.previewHash && (latest.status === 'live' || (sent.contactEmail ?? null) === (latest.contactEmail ?? null)) && sameWork(sent, latest);
  const left = latest.status === 'live' ? String(Number(latest.baseVersion ?? 0) + 1) : (latest.baseVersion ?? null);
  const version = await scheduleVersion(ctx, latest.meet);
  if (!repeated || version !== left) return null;
  const { schedule, problem } = await reviewOf(ctx, latest);
  return problem ? null : { status: latest.status, sessions: schedule.sessions.length, athletes: schedule.athletes, version };
}

export const publish = mutation({
  args: {
    meet: v.string(),
    options: builderOptionsValidator,
    edits: v.array(builderEditValidator),
    base: v.optional(scheduleBaseValidator),
    baseVersion: v.optional(baseVersionValidator),
    expectedDraft: expectedDraftValidator,
    expectedPublication: v.optional(v.union(v.string(), v.null())),
    previewHash: v.optional(v.string()),
    contactEmail: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, { meet, options, edits: sent, base, baseVersion, expectedDraft, expectedPublication, previewHash, contactEmail }): Promise<Outcome> => {
    const userId = await requireUserId(ctx);
    checked(options, sent, base);
    const edits = await withoutSuppressedEdits(ctx, meet, sent);
    const email = checkContactEmail(contactEmail);
    const row = await requireOpenMeet(ctx, meet);
    const previous = await publicationsForMeet(ctx, userId, row.name);
    const given = await answerAlreadyGiven(ctx, previous, { options, edits, base, baseVersion, contactEmail: email, expectedPublication, previewHash });
    if (given) {
      if (previous[0] && !previous[0].revisionChecked) await ctx.db.patch(previous[0]._id, { revisionChecked: true });
      return given;
    }
    const now = Date.now();
    const recent = await recentOfUser(ctx, userId);
    if (recent.filter((p) => p.createdAt > now - DAY_MS).length >= MAX_PUBLISHES_PER_DAY) {
      throw apiError(429, `at most ${MAX_PUBLISHES_PER_DAY} schedule publishes a day`, { max: MAX_PUBLISHES_PER_DAY });
    }
    const opened = await checkedVersion(ctx, row.name, baseVersion);
    const built = await buildOn(ctx, row, base ?? 'entries', options, edits);
    const schedule = built.schedule;
    const problem = (built.base === 'published' ? lockedEditProblem(built.schedule.locked) : null) ?? publishProblem(schedule, row);
    if (problem) throw apiError(400, problem);
    const live = await isOrganizer(ctx, row.name, userId);
    const stillListed = !live && built.base === 'published' ? unlistedRemovals(built.schedule) : [];
    if (stillListed.length > 0) throw apiError(400, stillListedProblem(stillListed));
    await checkedDraft(ctx, userId, row.name, expectedDraft);
    const revisionChecked = expectedPublication !== undefined;
    if (!revisionChecked && previous.some((earlier) => earlier.status === 'pending' && earlier.revisionChecked)) throw apiError(409, REFRESH_BUILDER);
    if (revisionChecked && (previous[0]?._id ?? null) !== expectedPublication) throw apiError(409, 'Another schedule was submitted. Reopen this meet to check it before publishing.');
    const builtHash = await previewHashOf(built);
    if (previewHash !== undefined && previewHash !== builtHash) throw apiError(409, 'The preview changed. Reopen this meet and review the schedule before publishing.');
    const version = live ? String(await writeBuild(ctx, row.name, built, { options, edits, base, baseVersion })) : opened;
    const names = namesOf(built.changes);
    for (const earlier of previous) {
      if (earlier.status === 'pending') await ctx.db.patch(earlier._id, { status: 'superseded', decidedAt: now, reviewTokenHash: undefined });
    }
    const status = live ? 'live' : 'pending';
    const publicationId = await ctx.db.insert('schedule_publications', {
      meet: row.name,
      userId,
      ...(email ? { contactEmail: email } : {}),
      options,
      edits,
      base: built.base,
      baseVersion: opened,
      previewHash: builtHash,
      revisionChecked,
      ...(names.added.length > 0 ? { added: [...names.added] } : {}),
      ...(names.removed.length > 0 ? { removed: [...names.removed] } : {}),
      status,
      createdAt: now,
      ...(live ? { decidedAt: now } : {}),
    });
    await ctx.scheduler.runAfter(0, internal.schedulePublications.email, { publicationId, attempt: 0 });
    return { status, sessions: schedule.sessions.length, athletes: schedule.athletes, version };
  },
});

export const publications = query({
  args: { meet: v.string() },
  handler: async (ctx, { meet }) => {
    const userId = await requireUserId(ctx);
    const recent = await publicationsForMeet(ctx, userId, meet);
    return {
      organizer: await isOrganizer(ctx, meet, userId),
      publications: recent.map(({ _id, status, createdAt, decidedAt }) => ({ id: _id, status, createdAt, decidedAt: decidedAt ?? null })),
    };
  },
});

export const emailContent = internalQuery({
  args: { publicationId: v.id('schedule_publications') },
  handler: async (ctx, { publicationId }) => {
    const publication = await ctx.db.get(publicationId);
    if (!publication) return null;
    const { meet, status, contactEmail, userId, emailedAt } = publication;
    const { schedule, changes, problem } = await reviewOf(ctx, publication);
    return { meet, status, contactEmail, userId, emailedAt, schedule, changes, problem, lastLiveAt: await lastLiveAt(ctx, meet), hasSchedule: await hasSchedule(ctx, meet) };
  },
});

export const setReviewToken = internalMutation({
  args: { publicationId: v.id('schedule_publications'), tokenHash: v.string(), expiresAt: v.number() },
  handler: async (ctx, { publicationId, tokenHash, expiresAt }) => {
    const publication = await ctx.db.get(publicationId);
    if (!publication || publication.status !== 'pending' || publication.emailedAt !== undefined) return false;
    await ctx.db.patch(publicationId, { reviewTokenHash: tokenHash, reviewTokenExpiresAt: expiresAt });
    return true;
  },
});

export const markEmailed = internalMutation({
  args: { publicationId: v.id('schedule_publications'), emailedAt: v.number() },
  handler: async (ctx, { publicationId, emailedAt }) => {
    if (await ctx.db.get(publicationId)) await ctx.db.patch(publicationId, { emailedAt });
  },
});

class SiteUrlMissing extends Data.TaggedError('SiteUrlMissing')<{ message: string }> {
  override readonly name = 'Error';
}

const newReviewLink = Effect.fnUntraced(function* (ctx: ActionCtx, publicationId: Id<'schedule_publications'>) {
  const site = process.env.CONVEX_SITE_URL;
  if (!site) return yield* new SiteUrlMissing({ message: 'schedule publication email: CONVEX_SITE_URL is not set' });
  const token = randomHex(32);
  const stored: boolean = yield* attempting(async () =>
    ctx.runMutation(internal.schedulePublications.setReviewToken, { publicationId, tokenHash: await sha256Hex(token), expiresAt: Date.now() + REVIEW_TOKEN_TTL_MS }),
  );
  return stored ? reviewUrl(site, publicationId, token) : null;
});

const emailPublication = Effect.fnUntraced(function* (ctx: ActionCtx, { publicationId, attempt }: { publicationId: Id<'schedule_publications'>; attempt: number }) {
  const to = process.env.MEET_SUBMISSION_EMAIL;
  if (!to) {
    console.warn(`schedule publication ${publicationId}: MEET_SUBMISSION_EMAIL is not set, so it was not emailed`);
    return;
  }
  const content = yield* attempting(() => ctx.runQuery(internal.schedulePublications.emailContent, { publicationId }));
  if (!content || content.emailedAt !== undefined || (content.status !== 'pending' && content.status !== 'live')) return;
  const link = content.status === 'pending' ? yield* newReviewLink(ctx, publicationId) : undefined;
  if (link === null) return;
  const { subject, html } = renderPublicationEmail({ ...content, ...(link ? { reviewUrl: link } : {}) });
  const sent = yield* sentOrRescheduled({
    of: `schedule publication ${publicationId}`,
    attempt,
    send: () => sendEmail(to, subject, html, { replyTo: content.contactEmail }),
    retryAfter: (delay) => ctx.scheduler.runAfter(delay, internal.schedulePublications.email, { publicationId, attempt: attempt + 1 }),
  });
  if (sent) yield* attempting(() => ctx.runMutation(internal.schedulePublications.markEmailed, { publicationId, emailedAt: Date.now() }));
});

export const email = internalAction({
  args: { publicationId: v.id('schedule_publications'), attempt: v.number() },
  handler: (ctx, args): Promise<void> => runHandler(emailPublication(ctx, args)),
});

async function decide(ctx: MutationCtx, publication: Doc<'schedule_publications'>, decision: Decision): Promise<DecisionResult> {
  if (publication.status !== 'pending') return { status: publication.status, message: `This schedule is already ${publication.status}.` };
  const now = Date.now();
  if (decision === 'reject') {
    await ctx.db.patch(publication._id, { status: 'rejected', decidedAt: now, reviewTokenHash: undefined });
    return { status: 'rejected', message: 'The schedule was rejected. Nothing on MeetCal changed.' };
  }
  const meet = await requireOpenMeet(ctx, publication.meet);
  if (publication.base === 'published' && !(await isPublished(ctx, meet.name))) throw apiError(409, BASE_GONE);
  const version = await scheduleVersion(ctx, meet.name);
  if (isStale(publication, version)) throw apiError(409, STALE_APPROVAL);
  const built = await buildOn(ctx, meet, publication.base ?? 'entries', publication.options, publication.edits);
  const refused = await approvalProblem(built, publication);
  if (refused) throw apiError(409, refused);
  const problem = publishProblem(built.schedule, meet);
  if (problem) throw apiError(409, `it can't go live now: ${problem}`);
  await writeBuild(ctx, publication.meet, built, publication);
  if (!(await isOrganizer(ctx, publication.meet, publication.userId))) {
    await ctx.db.insert('meet_organizers', { meet: publication.meet, userId: publication.userId, approvedAt: now });
  }
  await ctx.db.patch(publication._id, { status: 'approved', decidedAt: now, reviewTokenHash: undefined });
  return { status: 'approved', message: "The schedule is live, and its publisher is now the meet's organizer." };
}

async function publicationByToken(ctx: QueryCtx, id: string, tokenHash: string): Promise<Doc<'schedule_publications'> | null> {
  const publicationId = ctx.db.normalizeId('schedule_publications', id);
  const publication = publicationId === null ? null : await ctx.db.get(publicationId);
  if (!publication || publication.reviewTokenHash === undefined || publication.reviewTokenHash !== tokenHash) return null;
  if ((publication.reviewTokenExpiresAt ?? 0) < Date.now()) return null;
  return publication;
}

export const reviewByToken = internalQuery({
  args: { id: v.string(), tokenHash: v.string() },
  handler: async (ctx, { id, tokenHash }) => {
    const publication = await publicationByToken(ctx, id, tokenHash);
    if (!publication) return null;
    const { schedule, changes, problem } = await reviewOf(ctx, publication);
    return {
      meet: publication.meet,
      status: publication.status,
      contactEmail: publication.contactEmail,
      userId: publication.userId,
      schedule,
      changes,
      problem,
      lastLiveAt: await lastLiveAt(ctx, publication.meet),
      hasSchedule: await hasSchedule(ctx, publication.meet),
    };
  },
});

export const decideByToken = internalMutation({
  args: { id: v.string(), tokenHash: v.string(), decision: v.union(v.literal('approve'), v.literal('reject')) },
  handler: async (ctx, { id, tokenHash, decision }): Promise<DecisionResult | null> => {
    const publication = await publicationByToken(ctx, id, tokenHash);
    return publication ? await decide(ctx, publication, decision) : null;
  },
});

async function requirePublication(ctx: QueryCtx, publicationId: Id<'schedule_publications'>): Promise<Doc<'schedule_publications'>> {
  const publication = await ctx.db.get(publicationId);
  if (!publication) throw new Error(`no schedule publication ${publicationId}`);
  return publication;
}

export const approve = internalMutation({
  args: { publicationId: v.id('schedule_publications') },
  handler: async (ctx, { publicationId }) => decide(ctx, await requirePublication(ctx, publicationId), 'approve'),
});

export const reject = internalMutation({
  args: { publicationId: v.id('schedule_publications') },
  handler: async (ctx, { publicationId }) => decide(ctx, await requirePublication(ctx, publicationId), 'reject'),
});

export const pending = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db
      .query('schedule_publications')
      .withIndex('by_status_and_createdAt', (q) => q.eq('status', 'pending'))
      .order('desc')
      .take(PENDING_LIST_MAX);
    return rows.map(({ _id, meet, userId, contactEmail, createdAt, reviewTokenExpiresAt }) => ({
      publicationId: _id,
      meet,
      userId,
      contactEmail: contactEmail ?? null,
      createdAt,
      linkExpiresAt: reviewTokenExpiresAt ?? null,
    }));
  },
});

export const expire = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const stale = await ctx.db
      .query('schedule_publications')
      .withIndex('by_status_and_createdAt', (q) => q.eq('status', 'pending').lt('createdAt', now - PENDING_PUBLICATION_DAYS * DAY_MS))
      .take(EXPIRE_BATCH);
    for (const row of stale) await ctx.db.patch(row._id, { status: 'expired', decidedAt: now, reviewTokenHash: undefined });
    if (stale.length === EXPIRE_BATCH) await ctx.scheduler.runAfter(0, internal.schedulePublications.expire, {});
    return { expired: stale.length };
  },
});

function apiErrorText(error: unknown): string {
  if (error instanceof ConvexError && isRecord(error.data) && typeof error.data.error === 'string') return error.data.error;
  return errorMessage(error);
}

function html(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}

const answerOrExplain = (page: Effect.Effect<Response, AttemptFailed>, logged: string, shown: string) =>
  page.pipe(
    Effect.catch((failure) =>
      Effect.sync(() => {
        const message = apiErrorText(thrownError(failure));
        console.error(`${logged}: ${message}`);
        return html(renderReviewResult(`${shown}: ${message}`), 409);
      }),
    ),
  );

const linkExpired = () => html(renderReviewResult('This review link is not valid any more.'), 404);

const reviewPage = Effect.fnUntraced(function* (ctx: ActionCtx, id: string, token: string) {
  const content = yield* attempting(async () => ctx.runQuery(internal.schedulePublications.reviewByToken, { id, tokenHash: await sha256Hex(token) }));
  return content ? yield* computing(() => html(renderReviewPage({ ...content, publicationId: id, token }))) : linkExpired();
});

export const reviewPageHttp = httpAction((ctx, request) => {
  const params = new URL(request.url).searchParams;
  return runHandler(answerOrExplain(reviewPage(ctx, params.get('id') ?? '', params.get('token') ?? ''), 'schedule review page', "This schedule can't be reviewed"));
});

const decidedPage = Effect.fnUntraced(function* (ctx: ActionCtx, form: URLSearchParams, decision: Decision) {
  const result: DecisionResult | null = yield* attempting(async () =>
    ctx.runMutation(internal.schedulePublications.decideByToken, { id: form.get('id') ?? '', tokenHash: await sha256Hex(form.get('token') ?? ''), decision }),
  );
  return result ? html(renderReviewResult(result.message)) : linkExpired();
});

const decideFromForm = Effect.fnUntraced(function* (ctx: ActionCtx, request: Request) {
  const form = new URLSearchParams(yield* attempting(() => request.text()));
  const decision = form.get('decision');
  if (decision !== 'approve' && decision !== 'reject') return html(renderReviewResult('Choose Approve or Reject.'), 400);
  return yield* answerOrExplain(decidedPage(ctx, form, decision), 'schedule review', 'The schedule could not go live');
});

export const reviewDecisionHttp = httpAction((ctx, request) => runHandler(decideFromForm(ctx, request)));
