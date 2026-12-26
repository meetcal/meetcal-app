import { ConvexError } from 'convex/values';
import { getFunctionName } from 'convex/server';
import { approve, decideByToken, email, emailContent, expire, markEmailed, pending, publications, publish, reject, reviewByToken, reviewDecisionHttp, reviewPageHttp, setReviewToken } from '../convex/schedulePublications';
import { buildSchedule } from '../convex/lib/scheduleBuilder';
import { defaultBuilderOptions, type BuilderOptions } from '../convex/lib/scheduleBuilderOptions';
import { MAX_PUBLISHES_PER_DAY, PENDING_PUBLICATION_DAYS, platformLabel, publishedSchedule, publishProblem, renderPublicationEmail, reviewUrl } from '../convex/lib/schedulePublishing';
import { EMAIL_RETRY_DELAYS_MS, sendEmail } from '../convex/lib/email';
import { sha256Hex } from '../convex/lib/tokens';
import { handlerOf } from './support/fakeDb';
import { failureOf } from './support/errors';
import { builderMeet, previewed } from './support/scheduleBuilder';
import { defaults, deleteDraft, preview, saveDraft } from '../convex/scheduleBuilder';
import { fakeServer } from './support/server';

jest.mock('../convex/lib/email', () => ({ ...jest.requireActual('../convex/lib/email'), sendEmail: jest.fn() }));
const sendEmailMock = sendEmail as jest.MockedFunction<typeof sendEmail>;

const NOW = Date.UTC(2027, 0, 10, 12);
const MEET = 'Turkey Cup';
type Args = Record<string, unknown>;

const meetRow = builderMeet({ name: MEET });

const athlete = (name: string, gender: string, weightClass: string, entryTotal: number, extra: Args = {}) => ({
  memberId: `${name.length}${entryTotal}`,
  name,
  age: 30,
  club: 'Club',
  gender,
  weightClass,
  entryTotal,
  meet: MEET,
  adaptive: false,
  ...extra,
});

const roster = () => [athlete('Ann', 'Women', '58', 80), athlete('Bea', 'Women', '63', 90), athlete('Cal', 'Men', '89', 150)];
const options = (extra: Partial<BuilderOptions> = {}): BuilderOptions => ({ ...defaultBuilderOptions(meetRow), maxAthletesPerPlatform: 5, ...extra });

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  sendEmailMock.mockReset().mockResolvedValue('sent');
});
afterEach(() => jest.restoreAllMocks());

function server(seed: Record<string, Record<string, unknown>[]> = {}) {
  const store = fakeServer({ meets: [meetRow], athletes: roster(), ...seed });
  const functions: Record<string, unknown> = {
    'schedulePublications:emailContent': emailContent,
    'schedulePublications:setReviewToken': setReviewToken,
    'schedulePublications:markEmailed': markEmailed,
    'schedulePublications:reviewByToken': reviewByToken,
    'schedulePublications:decideByToken': decideByToken,
  };
  const run = (fn: unknown, args: Args) => {
    const registered = functions[getFunctionName(fn as never)];
    if (!registered) throw new Error(`no test handler for ${getFunctionName(fn as never)}`);
    return handlerOf<Args>(registered)(store.ctx, args);
  };
  const actionCtx = { ...store.ctx, runQuery: run, runMutation: run };
  return { ...store, action: (fn: unknown, args: Args) => handlerOf<Args>(fn)(actionCtx, args), http: (fn: unknown, request: Request) => handlerOf<Request, Response>(fn)(actionCtx, request) };
}

const sessionsOf = (store: ReturnType<typeof server>) =>
  store
    .rows('athletes')
    .map((a) => [a.name, a.sessionNumber ?? null, a.sessionPlatform ?? null])
    .sort();

describe('what a publish writes', () => {
  it('labels each platform by gender, classes, split and age group', () => {
    expect(platformLabel({ gender: 'Female', weightClasses: ['48', '53'], split: '', ageGroup: '' })).toBe('W 48, 53');
    expect(platformLabel({ gender: 'Male', weightClasses: ['89'], split: 'A', ageGroup: 'masters' })).toBe('M 89 A (Masters)');
    expect(platformLabel({ gender: 'Male', weightClasses: ['55'], split: '', ageGroup: 'youth' })).toBe('M 55 (Youth)');
  });

  it('turns a schedule into schedule rows and each athlete’s session', () => {
    const published = publishedSchedule(buildSchedule(roster(), options()));
    expect(published.rows).toEqual([
      { date: '2027-03-06', sessionId: 1, startTime: '09:00:00', weighInTime: '07:00:00', platform: 'Red', weightClass: 'W 58, 63' },
      { date: '2027-03-06', sessionId: 2, startTime: '11:00:00', weighInTime: '09:00:00', platform: 'Red', weightClass: 'M 89' },
    ]);
    expect(published.placements.map((p) => [p.name, p.sessionNumber, p.platform])).toEqual([
      ['Ann', 1, 'Red'],
      ['Bea', 1, 'Red'],
      ['Cal', 2, 'Red'],
    ]);
  });

  it('refuses a schedule with no entrants or with sessions left without a time', () => {
    expect(publishProblem(buildSchedule([], options()), meetRow)).toBe('the meet has no entrants to publish yet');
    expect(publishProblem(buildSchedule(roster(), options({ maxAthletesPerPlatform: 1, maxSessionsPerDay: 1 })), meetRow)).toBe(
      "2 sessions have no time; fit every session into the meet's days before publishing",
    );
    expect(publishProblem(buildSchedule(roster(), options()), meetRow)).toBeNull();
    expect(publishProblem(buildSchedule(roster(), options({ days: [{ date: '2026-03-06', firstStart: '09:00' }] })), meetRow)).toBe(
      "session 1 is on 2026-03-06, which is not one of the meet's days",
    );
  });
});

async function submit(store: ReturnType<typeof server>, extra: Args = {}, user = 'user_a') {
  return store.as(user)(publish, await previewed(store, user, { meet: MEET, options: options(), edits: [], ...extra }));
}

describe('publish', () => {
  it('holds a first publish for review without changing the meet, and emails it', async () => {
    const store = server();
    expect(await submit(store, { contactEmail: 'coach@example.com' })).toEqual({ status: 'pending', sessions: 2, athletes: 3, version: null });
    expect(store.rows('session_schedule')).toEqual([]);
    expect(sessionsOf(store).every(([, session]) => session === null)).toBe(true);
    expect(store.rows('schedule_publications').map((p) => [p.status, p.contactEmail])).toEqual([['pending', 'coach@example.com']]);
    expect(store.scheduled.map((s) => s.name)).toEqual(['schedulePublications:email']);
    expect(await store.as('user_a')(publications, { meet: MEET })).toMatchObject({ organizer: false, publications: [{ status: 'pending', decidedAt: null }] });
  });

  it("supersedes the same user's earlier pending publish of the meet", async () => {
    const store = server();
    const first = await previewed(store, 'user_a', { meet: MEET, options: options(), edits: [] });
    await store.as('user_a')(publish, first);
    await submit(store, { options: options({ platforms: ['Red', 'Blue'] }) });
    expect(await failureOf(store.as('user_a')(publish, first))).toMatchObject({ status: 409 });
    expect(store.rows('schedule_publications').map((p) => p.status)).toEqual(['superseded', 'pending']);
  });

  it('keeps a pending publish as sent when a repeat corrects the contact email', async () => {
    const store = server();
    const request = await previewed(store, 'user_a', { meet: MEET, options: options(), edits: [], contactEmail: 'coahc@example.com' });
    await store.as('user_a')(publish, request);
    expect(await store.as('user_a')(publish, request)).toMatchObject({ status: 'pending' });
    expect(await failureOf(store.as('user_a')(publish, { ...request, contactEmail: 'coach@example.com' }))).toMatchObject({ status: 409 });
    await submit(store, { contactEmail: 'coach@example.com' });
    expect(store.rows('schedule_publications').map((p) => [p.status, p.contactEmail])).toEqual([['superseded', 'coahc@example.com'], ['pending', 'coach@example.com']]);
  });

  it('never publishes a deleted draft or changes a submitted preview when the draft is deleted afterwards', async () => {
    const args = { meet: MEET, options: options(), edits: [] };
    for (const first of ['delete', 'publish']) {
      const store = server();
      const call = store.as('user_a');
      await call(saveDraft, { ...args, expectedDraft: null });
      const request = { ...await previewed(store, 'user_a', args), expectedDraft: NOW };
      if (first === 'publish') await call(publish, request);
      await call(deleteDraft, { meet: MEET, expectedDraft: NOW });
      if (first === 'publish') expect(await call(publish, request)).toMatchObject({ status: 'pending', sessions: 2, athletes: 3 });
      else expect(await failureOf(call(publish, request))).toMatchObject({ status: 409 });
      expect(store.rows('schedule_publications')).toHaveLength(first === 'publish' ? 1 : 0);
      expect(store.rows('session_schedule')).toEqual([]);
    }
  });

  it('answers a repeated live publish without publishing again, and records the work the live version came from', async () => {
    const store = server({ meet_organizers: [{ meet: MEET, userId: 'user_a', approvedAt: 1 }] });
    const call = store.as('user_a');
    const work = { meet: MEET, options: options({ platforms: ['Red', 'Blue'], maxAthletesPerPlatform: 1 }), edits: [{ kind: 'swapSessions', session: 1, withSession: 2 }] };
    await call(saveDraft, { ...work, expectedDraft: null });
    const request = { ...await previewed(store, 'user_a', work), expectedDraft: NOW };
    const answer = await call(publish, request);
    const written = [store.rows('session_schedule'), sessionsOf(store)];
    expect(await call(publish, request)).toEqual(answer);
    expect([store.rows('session_schedule'), sessionsOf(store)]).toEqual(written);
    expect(store.rows('schedule_publications')).toHaveLength(1);
    expect(await call(defaults, { meet: MEET })).toMatchObject({ version: '1', published: { source: { options: work.options, edits: work.edits, basis: { base: 'entries', baseVersion: null } } } });
    expect(await failureOf(call(publish, { ...request, edits: [] }))).toMatchObject({ status: 409 });
  });

  it('refuses changed assignments at submission, review and approval even when the totals still fit', async () => {
    const store = server();
    const args = { meet: MEET, options: options(), edits: [] };
    const call = store.as('user_a');
    const original = await previewed(store, 'user_a', args);
    const id = String(store.docs('athletes')[0]?._id);
    await store.db.patch(id, { gender: 'Men' });
    expect(await failureOf(call(publish, original))).toMatchObject({ status: 409 });
    await submit(store);
    const publicationId = String(store.docs('schedule_publications')[0]?._id);
    const token = { id: publicationId, tokenHash: 'review' };
    await call(setReviewToken, { publicationId, tokenHash: token.tokenHash, expiresAt: NOW + 5000 });
    await store.db.patch(id, { gender: 'Women' });
    expect(await call(reviewByToken, token)).toMatchObject({ problem: expect.any(String), schedule: { sessions: [] } });
    expect(await failureOf(call(decideByToken, { ...token, decision: 'approve' }))).toMatchObject({ status: 409 });
    expect(await failureOf(call(approve, { publicationId }))).toMatchObject({ status: 409 });
    expect(store.rows('session_schedule')).toEqual([]);
    expect(store.rows('meet_organizers')).toEqual([]);
  });

  it('serves a site that sends no revisions until a site that does saves or deletes the same draft', async () => {
    const store = server();
    const call = store.as('user_a');
    const work = { meet: MEET, options: options(), edits: [], baseVersion: null };
    const changed = { ...work, options: options({ platforms: ['Red', 'Blue'] }) };
    const refused = { status: 409, error: expect.stringContaining('new tab') };
    for (const saved of [work, changed]) await call(saveDraft, saved);
    expect(await call(deleteDraft, { meet: MEET })).toEqual({ deleted: true });
    const { updatedAt } = await call(saveDraft, changed) as { updatedAt: number };
    expect(updatedAt).toBeGreaterThan(NOW + 2);

    expect(await call(publish, changed)).toMatchObject({ status: 'pending' });
    const [submitted] = store.docs('schedule_publications');
    expect(submitted).toMatchObject(await call(preview, changed).then((board) => ({ previewHash: (board as { previewHash: string }).previewHash })));

    expect(await call(saveDraft, { ...changed, expectedDraft: updatedAt })).toEqual({ meet: MEET, updatedAt });
    for (const [write, args] of [[saveDraft, work], [deleteDraft, { meet: MEET }], [publish, work]] as const) {
      expect(await failureOf(call(write, args))).toMatchObject(refused);
    }
    expect(store.rows('schedule_drafts')).toMatchObject([{ options: changed.options, updatedAt }]);
    await call(deleteDraft, { meet: MEET, expectedDraft: updatedAt });
    expect(await failureOf(call(saveDraft, work))).toMatchObject(refused);

    expect(await call(approve, { publicationId: String(submitted?._id) })).toMatchObject({ status: 'approved' });
    expect(await store.as('user_b')(saveDraft, work)).toMatchObject({ meet: MEET });
  });

  it('keeps a submission that sent its revisions from being replaced by a site that sends none', async () => {
    const store = server();
    const call = store.as('user_a');
    const work = { meet: MEET, options: options(), edits: [], baseVersion: null };
    const other = { ...work, options: options({ platforms: ['Red', 'Blue'] }) };
    const sent = await previewed(store, 'user_a', work);
    await call(publish, work);
    expect(await call(publish, sent)).toMatchObject({ status: 'pending' });
    expect(await failureOf(call(publish, other))).toMatchObject({ status: 409, error: expect.stringContaining('new tab') });
    const [kept, ...more] = store.docs('schedule_publications');
    expect(more).toEqual([]);
    expect(kept).toMatchObject({ status: 'pending', options: options() });

    await call(reject, { publicationId: String(kept?._id) });
    for (const unsent of [other, work]) expect(await call(publish, unsent)).toMatchObject({ status: 'pending' });
    expect(store.rows('schedule_publications').map((row) => row.status)).toEqual(['rejected', 'superseded', 'pending']);

    await submit(store, { options: other.options });
    expect(await failureOf(call(publish, work))).toMatchObject({ status: 409, error: expect.stringContaining('new tab') });
  });

  it("puts an organizer's publish live at once", async () => {
    const store = server({ meet_organizers: [{ meet: MEET, userId: 'user_a', approvedAt: 1 }] });
    const answer = await submit(store);
    expect(answer).toEqual({ status: 'live', sessions: 2, athletes: 3, version: '1' });
    expect(store.rows('schedule_revisions')).toEqual([{ meet: MEET, revision: 1, options: options(), edits: [] }]);
    expect(sessionsOf(store)).toEqual([
      ['Ann', 1, 'Red'],
      ['Bea', 1, 'Red'],
      ['Cal', 2, 'Red'],
    ]);
    expect(store.rows('session_schedule').map((r) => [r.sessionId, r.platform, r.weightClass, r.meet])).toEqual([
      [1, 'Red', 'W 58, 63', MEET],
      [2, 'Red', 'M 89', MEET],
    ]);
    expect(store.rows('view_hints').length).toBeGreaterThan(0);
  });

  it('places each of two entrants who share a membership number and name', async () => {
    const twins = [athlete('Sam Lee', 'Women', '58', 70, { memberId: 'placeholder-sam' }), athlete('Sam Lee', 'Women', '63', 90, { memberId: 'placeholder-sam' })];
    const store = server({ athletes: twins, meet_organizers: [{ meet: MEET, userId: 'user_a', approvedAt: 1 }] });
    await submit(store, { options: options({ maxAthletesPerPlatform: 1 }) });
    expect(sessionsOf(store)).toEqual([
      ['Sam Lee', 1, 'Red'],
      ['Sam Lee', 2, 'Red'],
    ]);
  });

  it('needs sign-in, a schedule that fits, a meet not over, and a daily allowance', async () => {
    const recent = Array.from({ length: MAX_PUBLISHES_PER_DAY }, () => ({ meet: 'Other', userId: 'user_b', options: options(), edits: [], status: 'rejected', createdAt: NOW - 1000 }));
    const store = server({ schedule_publications: recent });
    expect(await failureOf(store.as(null)(publish, { meet: MEET, options: options(), edits: [] }))).toEqual({ status: 401, error: 'unauthorized' });
    expect(await failureOf(store.as('user_a')(publish, { meet: MEET, options: options({ maxAthletesPerPlatform: 1, maxSessionsPerDay: 1 }), edits: [] }))).toMatchObject({ status: 400 });
    expect(await failureOf(store.as('user_a')(publish, { meet: MEET, options: options(), edits: [], contactEmail: 'nope' }))).toEqual({ status: 400, error: 'contact email is not an email address' });
    expect(await failureOf(store.as('user_b')(publish, { meet: MEET, options: options(), edits: [] }))).toMatchObject({ status: 429 });
    const over = server({ meets: [{ ...meetRow, status: 'completed' }] });
    expect(await failureOf(over.as('user_a')(publish, { meet: MEET, options: options(), edits: [] }))).toMatchObject({ status: 409 });
  });
});

describe('review', () => {
  it('writes exactly the reviewed times, labels, platforms and placements after an edit', async () => {
    const store = server();
    const args = { meet: MEET, options: options({ platforms: ['Red', 'Blue'], maxAthletesPerPlatform: 1 }), edits: [{ kind: 'swapSessions', session: 1, withSession: 2 }] };
    const call = store.as('user_a');
    const board = await call(preview, args) as { previewHash: string; sessions: { number: number; date: string; startTime: string; weighInTime: string; groups: { label: string; platform: string; athletes: { name: string }[] }[] }[] };
    expect(board).toMatchObject({ warnings: [] });
    expect(board.sessions[0]?.groups.flatMap((g) => g.athletes.map((a) => a.name))).toEqual(['Cal']);
    await call(publish, { ...args, previewHash: board.previewHash, expectedDraft: null, expectedPublication: null });
    const publicationId = String(store.docs('schedule_publications')[0]?._id);
    const token = { id: publicationId, tokenHash: 'review' };
    await call(setReviewToken, { publicationId, tokenHash: token.tokenHash, expiresAt: NOW + 5000 });
    const review = await call(reviewByToken, token) as { schedule: { sessions: unknown[] } };
    expect(board.sessions).toMatchObject(review.schedule.sessions);
    expect(await call(decideByToken, { ...token, decision: 'approve' })).toMatchObject({ status: 'approved' });
    expect(store.rows('session_schedule')).toEqual(board.sessions.flatMap(({ number, date, startTime, weighInTime, groups }) =>
      groups.map(({ platform, label }) => ({ meet: MEET, sessionId: number, date, startTime, weighInTime, platform, weightClass: label }))));
    expect(sessionsOf(store)).toEqual(board.sessions.flatMap(({ number, groups }) =>
      groups.flatMap(({ platform, athletes }) => athletes.map(({ name }) => [name, number, platform]))).sort());
  });

  async function pendingPublication(store: ReturnType<typeof server>, extra: Partial<BuilderOptions> = {}) {
    await submit(store, { options: options(extra) });
    const [row] = store.docs('schedule_publications');
    return String(row?._id);
  }

  it('approves from the CLI: the schedule goes live and the publisher becomes the organizer', async () => {
    const store = server();
    const publicationId = await pendingPublication(store);
    expect(await store.as(null)(pending)).toEqual([{ publicationId, meet: MEET, userId: 'user_a', contactEmail: null, createdAt: NOW, linkExpiresAt: null }]);
    expect(await store.as(null)(approve, { publicationId })).toEqual({ status: 'approved', message: "The schedule is live, and its publisher is now the meet's organizer." });
    expect(sessionsOf(store).map(([, session]) => session)).toEqual([1, 1, 2]);
    expect(store.rows('meet_organizers').map((o) => [o.meet, o.userId])).toEqual([[MEET, 'user_a']]);
    expect(await store.as(null)(approve, { publicationId })).toEqual({ status: 'approved', message: 'This schedule is already approved.' });
    expect(await store.as(null)(pending)).toEqual([]);
  });

  it('refuses to approve once the meet is over, keeping it pending', async () => {
    const store = server();
    const publicationId = await pendingPublication(store);
    const [meet] = store.docs('meets');
    await store.db.patch(String(meet?._id), { status: 'completed' });
    expect(await failureOf(store.as(null)(approve, { publicationId }))).toEqual({ status: 409, error: 'this meet is over, so its schedule can no longer be published' });
    expect(store.rows('schedule_publications').map((p) => p.status)).toEqual(['pending']);
    expect(store.rows('meet_organizers')).toEqual([]);
  });

  it('lists the newest pending publishes first, and expires ones nobody reviewed', async () => {
    const day = 24 * 60 * 60 * 1000;
    const rows = [0, 1, 2].map((i) => ({ meet: MEET, userId: `u${i}`, options: options(), edits: [], status: 'pending', createdAt: NOW - (PENDING_PUBLICATION_DAYS + 1 - i * 10) * day }));
    const store = server({ schedule_publications: rows });
    expect(((await store.as(null)(pending)) as { userId: string }[]).map((p) => p.userId)).toEqual(['u2', 'u1', 'u0']);
    expect(await store.as(null)(expire)).toEqual({ expired: 1 });
    expect(store.rows('schedule_publications').map((p) => [p.userId, p.status])).toEqual([
      ['u0', 'expired'],
      ['u1', 'pending'],
      ['u2', 'pending'],
    ]);
  });

  it('rejects without changing the meet', async () => {
    const store = server();
    const publicationId = await pendingPublication(store);
    expect(await store.as(null)(reject, { publicationId })).toEqual({ status: 'rejected', message: 'The schedule was rejected. Nothing on MeetCal changed.' });
    expect(store.rows('session_schedule')).toEqual([]);
    expect(store.rows('meet_organizers')).toEqual([]);
  });

  it('refuses to approve once the entries no longer fit, keeping it pending', async () => {
    const store = server();
    const publicationId = await pendingPublication(store, { maxSessionsPerDay: 2 });
    for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) await store.db.insert('athletes', athlete(`Late ${i}`, 'Men', String(60 + i * 5), 100));
    expect(await failureOf(store.as(null)(approve, { publicationId }))).toMatchObject({ status: 409 });
    expect(store.rows('schedule_publications').map((p) => p.status)).toEqual(['pending']);
  });

  it('decides by a review link only with its token, before it expires, and only once', async () => {
    const store = server();
    const publicationId = await pendingPublication(store);
    await store.as(null)(setReviewToken, { publicationId, tokenHash: await sha256Hex('secret'), expiresAt: NOW + 1000 });
    expect(await store.as(null)(decideByToken, { id: publicationId, tokenHash: await sha256Hex('wrong'), decision: 'approve' })).toBeNull();
    expect(await store.as(null)(decideByToken, { id: 'not-an-id', tokenHash: await sha256Hex('secret'), decision: 'approve' })).toBeNull();
    jest.spyOn(Date, 'now').mockReturnValue(NOW + 2000);
    expect(await store.as(null)(decideByToken, { id: publicationId, tokenHash: await sha256Hex('secret'), decision: 'approve' })).toBeNull();
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    expect(await store.as(null)(decideByToken, { id: publicationId, tokenHash: await sha256Hex('secret'), decision: 'reject' })).toMatchObject({ status: 'rejected' });
    expect(await store.as(null)(decideByToken, { id: publicationId, tokenHash: await sha256Hex('secret'), decision: 'approve' })).toBeNull();
  });

  it('shows a plain page, not a server error, when the review cannot be read', async () => {
    const failing = { runQuery: async () => Promise.reject(new ConvexError({ status: 400, error: 'the platform name is too long' })) };
    const page = await handlerOf<Request, Response>(reviewPageHttp)(failing, new Request('https://x.convex.site/schedule-builder/review?id=p1&token=secret'));
    expect(page.status).toBe(409);
    expect(await page.text()).toContain("This schedule can't be reviewed: the platform name is too long");
    const unrenderable = await handlerOf<Request, Response>(reviewPageHttp)({ runQuery: async () => ({}) }, new Request('https://x.convex.site/schedule-builder/review?id=p1&token=secret'));
    expect(unrenderable.status).toBe(409);
  });

  it('explains a decision that cannot be made: none chosen, an expired link, or a schedule that cannot go live', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const post = (decision: string) => new Request('https://x.convex.site/schedule-builder/review', { method: 'POST', body: new URLSearchParams({ id: 'p1', token: 'secret', decision }) });
    const deciding = (runMutation: () => Promise<unknown>) => ({ runMutation: jest.fn(runMutation) });
    const read = async (ctx: ReturnType<typeof deciding>, decision: string) => {
      const page = await handlerOf<Request, Response>(reviewDecisionHttp)(ctx, post(decision));
      return { status: page.status, text: await page.text() };
    };
    const untouched = deciding(async () => null);
    expect(await read(untouched, 'later')).toEqual({ status: 400, text: expect.stringContaining('Choose Approve or Reject.') });
    expect(untouched.runMutation).not.toHaveBeenCalled();
    expect(await read(deciding(async () => null), 'approve')).toEqual({ status: 404, text: expect.stringContaining('This review link is not valid any more.') });
    const refused = deciding(async () => Promise.reject(new ConvexError({ status: 409, error: 'this meet is over' })));
    expect(await read(refused, 'approve')).toEqual({ status: 409, text: expect.stringContaining('The schedule could not go live: this meet is over') });
    expect(console.error).toHaveBeenCalledWith('schedule review: this meet is over');
  });

  it('shows a review page for a valid link, and acts only on a posted decision', async () => {
    const store = server();
    const publicationId = await pendingPublication(store);
    await store.as(null)(setReviewToken, { publicationId, tokenHash: await sha256Hex('secret'), expiresAt: NOW + 1000 });
    const page = await store.http(reviewPageHttp, new Request(`https://x.convex.site/schedule-builder/review?id=${publicationId}&token=secret`));
    expect(page.status).toBe(200);
    const body = await page.text();
    expect(body).toContain('<button name="decision" value="approve">Approve</button>');
    expect(body).toContain('Turkey Cup: 3 athletes in 2 sessions');
    expect(store.rows('schedule_publications').map((p) => p.status)).toEqual(['pending']);
    expect((await store.http(reviewPageHttp, new Request(`https://x.convex.site/schedule-builder/review?id=${publicationId}&token=bad`))).status).toBe(404);
    const posted = await store.http(
      reviewDecisionHttp,
      new Request('https://x.convex.site/schedule-builder/review', { method: 'POST', body: new URLSearchParams({ id: publicationId, token: 'secret', decision: 'approve' }) }),
    );
    expect(posted.status).toBe(200);
    expect(await posted.text()).toContain('The schedule is live');
    expect(store.rows('schedule_publications').map((p) => p.status)).toEqual(['approved']);
  });
});

describe('email', () => {
  const env = process.env;
  beforeEach(() => {
    process.env = { ...env, MEET_SUBMISSION_EMAIL: 'review@example.com', CONVEX_SITE_URL: 'https://x.convex.site' };
  });
  afterEach(() => {
    process.env = env;
  });

  it('sends a pending publish with a review link whose token only its hash is kept for', async () => {
    const store = server();
    await submit(store, { contactEmail: 'coach@example.com' });
    const [row] = store.docs('schedule_publications');
    await store.action(email, { publicationId: row?._id, attempt: 0 });
    const [to, subject, html, extra] = sendEmailMock.mock.calls[0] ?? [];
    expect([to, subject, extra]).toEqual(['review@example.com', 'Schedule to review: Turkey Cup', { replyTo: 'coach@example.com' }]);
    const token = /token=([0-9a-f]{64})/.exec(String(html))?.[1] ?? '';
    const [stored] = store.rows('schedule_publications');
    expect(stored?.reviewTokenHash).toBe(await sha256Hex(token));
    expect(String(html)).not.toContain(String(stored?.reviewTokenHash));
    expect(stored?.emailedAt).toBe(NOW);
    await store.action(email, { publicationId: row?._id, attempt: 0 });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

  it("says when a pending publish would replace an organizer's live schedule", async () => {
    const store = server({ meet_organizers: [{ meet: MEET, userId: 'user_a', approvedAt: 1 }] });
    await submit(store);
    expect(await failureOf(store.as('user_b')(publish, { meet: MEET, options: options(), edits: [] }))).toMatchObject({ status: 409 });
    await submit(store, { baseVersion: '1' }, 'user_b');
    const pendingRow = store.docs('schedule_publications').find((p) => p.status === 'pending');
    await store.action(email, { publicationId: pendingRow?._id, attempt: 0 });
    const html = String(sendEmailMock.mock.calls[0]?.[2]);
    expect(html).toContain("The organizer's schedule went live on 2027-01-10; approving replaces it");
    expect(html).not.toContain('no organizer yet');
  });

  it('says when a pending publish would replace a schedule loaded some other way', async () => {
    const loaded = [{ meet: MEET, date: '2027-03-06', sessionId: 1, startTime: '10:00:00', weighInTime: '08:00:00', platform: 'Red', weightClass: '' }];
    const store = server({ session_schedule: loaded });
    await submit(store);
    const [row] = store.docs('schedule_publications');
    await store.action(email, { publicationId: row?._id, attempt: 0 });
    expect(String(sendEmailMock.mock.calls[0]?.[2])).toContain("Approving replaces the meet's current schedule");
  });

  it("tells you about an organizer's live publish, without a link", async () => {
    const store = server({ meet_organizers: [{ meet: MEET, userId: 'user_a', approvedAt: 1 }] });
    await submit(store);
    const [row] = store.docs('schedule_publications');
    await store.action(email, { publicationId: row?._id, attempt: 0 });
    expect(sendEmailMock.mock.calls[0]?.[1]).toBe('Schedule updated: Turkey Cup');
    expect(String(sendEmailMock.mock.calls[0]?.[2])).not.toContain('token=');
  });

  it('retries a failed send, and sends nothing without an address', async () => {
    const store = server();
    await submit(store);
    const [row] = store.docs('schedule_publications');
    const down = new Error('OneSignal down');
    sendEmailMock.mockRejectedValueOnce(down);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await store.action(email, { publicationId: row?._id, attempt: 0 });
    expect(store.scheduled.at(-1)).toMatchObject({ name: 'schedulePublications:email', delayMs: EMAIL_RETRY_DELAYS_MS[0], args: { publicationId: row?._id, attempt: 1 } });
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('retrying in 60s'), expect.anything());
    expect(jest.mocked(console.warn).mock.calls.at(-1)?.[1]).toBe(down);
    process.env = { ...env, MEET_SUBMISSION_EMAIL: '' };
    sendEmailMock.mockClear();
    await store.action(email, { publicationId: row?._id, attempt: 1 });
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('fails with the original error after the last retry, and names a missing site address', async () => {
    const store = server();
    await submit(store);
    const publicationId = store.docs('schedule_publications')[0]?._id;
    const down = new Error('OneSignal down');
    sendEmailMock.mockRejectedValueOnce(down);
    await expect(store.action(email, { publicationId, attempt: EMAIL_RETRY_DELAYS_MS.length })).rejects.toBe(down);
    process.env = { ...env, MEET_SUBMISSION_EMAIL: 'review@example.com', CONVEX_SITE_URL: '' };
    await expect(store.action(email, { publicationId, attempt: 0 })).rejects.toThrow('CONVEX_SITE_URL is not set');
  });

  it('sends nothing when the publication was decided before its review link was stored', async () => {
    const pendingEmail = { meet: MEET, status: 'pending', userId: 'user_a', schedule: buildSchedule(roster(), options()), changes: { added: [], removed: [] }, lastLiveAt: null, hasSchedule: false };
    const decided = { runQuery: async () => pendingEmail, runMutation: jest.fn(async () => false) };
    await handlerOf<{ publicationId: string; attempt: number }>(email)(decided, { publicationId: 'p1', attempt: 0 });
    expect(decided.runMutation).toHaveBeenCalledTimes(1);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('builds review links on the deployment site', () => {
    expect(reviewUrl('https://x.convex.site/', 'id1', 'abc')).toBe('https://x.convex.site/schedule-builder/review?id=id1&token=abc');
    const schedule = buildSchedule(roster(), options());
    expect(renderPublicationEmail({ meet: '<b>Cup</b>', status: 'pending', userId: 'u', schedule, changes: { added: [], removed: [] }, lastLiveAt: null, hasSchedule: false }).html).toContain('&lt;b&gt;Cup&lt;/b&gt;');
  });
});
