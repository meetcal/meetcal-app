import { getFunctionName } from 'convex/server';
import {
  claimLoad,
  claimSearch,
  defaults,
  deleteDraft,
  draft,
  drafts,
  finishLoad,
  isPublished,
  LOAD_COOLDOWN_MS,
  MAX_DRAFTS_PER_USER,
  preview,
  saveDraft,
  SIGNED_OUT_LOADS_PER_HOUR,
  SIGNED_OUT_SEARCHES_PER_HOUR,
  USER_LOADS_PER_HOUR,
  USER_SEARCHES_PER_HOUR,
} from '../convex/scheduleBuilder';
import {
  listedMeetProblem,
  load,
  LOAD_BUDGET_MS,
  MAX_SEARCH_LENGTH,
  MAX_SEARCH_PAGES,
  MAX_SEARCH_RESULTS,
  MIN_SEARCH_LENGTH,
  search,
  SEARCH_BUDGET_MS,
  sport80LinkOf,
} from '../convex/scheduleBuilderLoad';
import { publish } from '../convex/schedulePublications';
import { recordSport80Entrants, upsertEntryAthletes, upsertMeets } from '../convex/ingest';
import { addFromBuilder, BUILDER_TARGETS_MAX } from '../convex/scrapers/entryTargets';
import { entriesMeet } from '../convex/scrapers/queries';
import { fetchJson } from '../convex/scrapers/lib/http';
import type { Entry } from '../convex/scrapers/parse/entries';
import { defaultBuilderOptions } from '../convex/lib/scheduleBuilderOptions';
import { fakeMutationCtx, handlerOf } from './support/fakeDb';
import { failureOf } from './support/errors';
import { builderMeet } from './support/scheduleBuilder';
import { fakeServer } from './support/server';

const mockReadTitle = jest.fn<Promise<string>, [url: string, retry?: string]>();
const mockReadEntries = jest.fn<Promise<Entry[]>, [ctx: unknown, url: string, meet: string, retry?: string]>();
jest.mock('../convex/scrapers/entries', () => {
  const { attempting } = jest.requireActual<typeof import('../convex/lib/effects')>('../convex/lib/effects');
  return {
    ...jest.requireActual('../convex/scrapers/entries'),
    entriesTitle: (...asked: Parameters<typeof mockReadTitle>) => attempting(() => mockReadTitle(...asked)),
    knownEntries: (...asked: Parameters<typeof mockReadEntries>) => attempting(() => mockReadEntries(...asked)),
  };
});
jest.mock('../convex/scrapers/lib/http', () => ({ ...jest.requireActual('../convex/scrapers/lib/http'), fetchJson: jest.fn() }));
const fetchJsonMock = jest.mocked(fetchJson);

const NOW = Date.UTC(2027, 0, 10, 12);
const MEET = '2027 Turkey Cup';
type Args = Record<string, unknown>;

beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(NOW));
afterEach(() => jest.restoreAllMocks());

const meetRow = builderMeet({ name: MEET, endDate: '2027-03-07' });

const athlete = (name: string, gender: string, weightClass: string, entryTotal: number) => ({
  memberId: String(name.length * 1000 + entryTotal),
  name,
  age: 30,
  club: 'Club',
  gender,
  weightClass,
  entryTotal,
  meet: MEET,
  adaptive: false,
});

const server = (seed: Record<string, Record<string, unknown>[]> = {}) => fakeServer({ meets: [meetRow], ...seed });

const options = () => defaultBuilderOptions(meetRow);

describe('defaults and preview', () => {
  it("answers the meet's dates and default options to anyone", async () => {
    const { as } = server();
    expect(await as(null)(defaults, { meet: MEET })).toEqual({
      meet: MEET,
      startDate: '2027-03-06',
      endDate: '2027-03-07',
      timeZone: 'America/Chicago',
      status: 'upcoming',
      options: options(),
      sport80Link: 'https://usaweightlifting.sport80.com/public/events/15084',
      version: null,
      published: null,
    });
  });

  it('builds the stored roster signed out, and 404s an unknown meet', async () => {
    const { as } = server({ athletes: [athlete('Ann', 'Women', '58', 80), athlete('Bob', 'Male', '89', 150)] });
    const built = (await as(null)(preview, { meet: MEET, options: options(), edits: [] })) as { athletes: number; sessions: { groups: { gender: string }[] }[] };
    expect(built.athletes).toBe(2);
    expect(built.sessions.map((s) => s.groups.map((g) => g.gender))).toEqual([['Female'], ['Male']]);
    const labelled = (await as(null)(preview, { meet: MEET, options: options(), edits: [] })) as { sessions: { groups: { label: string }[] }[] };
    expect(labelled.sessions.map((s) => s.groups.map((g) => g.label))).toEqual([['W 58'], ['M 89']]);
    expect(await failureOf(as(null)(preview, { meet: 'Nope', options: options(), edits: [] }))).toEqual({ status: 404, error: 'meet not found' });
  });

  it('refuses options outside the limits before reading anything', async () => {
    const { as } = server();
    expect(await failureOf(as(null)(preview, { meet: 'Nope', options: { ...options(), platforms: [] }, edits: [] }))).toEqual({
      status: 400,
      error: 'platforms must name 1 to 6 platforms',
      max: 6,
    });
  });
});

describe('whether a schedule is published', () => {
  type Seat = { sessionNumber?: number; sessionPlatform?: string };
  const entrant = (seat: Seat = {}, meet = MEET) => ({ ...athlete('Ann', 'Women', '58', 80), meet, ...seat });
  const askedOf = async (athletes: ReturnType<typeof entrant>[]) => {
    const store = fakeMutationCtx({ athletes });
    const published = await isPublished(store.ctx as unknown as Parameters<typeof isPublished>[0], MEET);
    return { published, athletesRead: store.reads.count };
  };

  it.each([
    ['an empty roster', []],
    ['a roster without sessions', [entrant(), entrant()]],
    ['sessions whose platforms are blank or missing', [entrant({ sessionNumber: 1 }), entrant({ sessionNumber: 1, sessionPlatform: '' }), entrant({ sessionNumber: 2, sessionPlatform: '  ' })]],
    ['platforms without a session number', [entrant({ sessionPlatform: 'Red' })]],
    ["other meets' sessions", [entrant(), entrant({ sessionNumber: 1, sessionPlatform: 'Red' }, '2026 Turkey Cup'), entrant({ sessionNumber: 1, sessionPlatform: 'Red' }, '2028 Turkey Cup')]],
  ])('is not published with %s', async (_what, athletes) => {
    expect((await askedOf(athletes)).published).toBe(false);
  });

  it.each([
    ['a missing platform', {}],
    ['an empty platform', { sessionPlatform: '' }],
    ['a platform of spaces', { sessionPlatform: '  ' }],
  ])('is published when a session with %s sorts before a complete one', async (_what, platform) => {
    expect((await askedOf([entrant(), entrant({ sessionNumber: 1, ...platform }), entrant({ sessionNumber: 1, sessionPlatform: 'Red' })])).published).toBe(true);
  });

  it('reads one athlete of a published meet, however long its roster', async () => {
    const waiting = Array.from({ length: 40 }, () => entrant());
    const seated = Array.from({ length: 60 }, (_, i) => entrant({ sessionNumber: 1 + (i % 6), sessionPlatform: 'Red' }));
    expect(await askedOf([...waiting, ...seated])).toEqual({ published: true, athletesRead: 1 });
  });

  it('reads no athlete of a meet without sessions', async () => {
    expect(await askedOf(Array.from({ length: 40 }, () => entrant()))).toEqual({ published: false, athletesRead: 0 });
  });
});

describe('drafts', () => {
  it('saves, lists, reads and deletes only the signed-in user’s drafts', async () => {
    const { as, db } = server();
    const edits = [{ kind: 'swapSessions', session: 1, withSession: 2 }];
    expect(await as('user_a')(saveDraft, { meet: MEET, options: options(), edits, expectedDraft: null })).toEqual({ meet: MEET, updatedAt: NOW });
    expect(await as('user_a')(drafts)).toEqual([{ meet: MEET, updatedAt: NOW }]);
    expect(await as('user_b')(drafts)).toEqual([]);
    expect(await as('user_a')(draft, { meet: MEET })).toEqual({ meet: MEET, options: options(), edits, basis: { base: 'entries', baseVersion: null }, updatedAt: NOW });
    await db.insert('schedule_revisions', { meet: MEET, revision: 1 });
    expect(await failureOf(as('user_a')(saveDraft, { meet: MEET, options: options(), edits, baseVersion: null, expectedDraft: NOW }))).toMatchObject({ status: 409 });
    await as('user_a')(saveDraft, { meet: MEET, options: options(), edits, base: 'published', baseVersion: '1', expectedDraft: NOW });
    expect(await as('user_a')(draft, { meet: MEET })).toMatchObject({ basis: { base: 'published', baseVersion: '1' } });
    expect(await as('user_b')(draft, { meet: MEET })).toBeNull();
    expect(await as('user_b')(deleteDraft, { meet: MEET, expectedDraft: null })).toEqual({ deleted: false });
    expect(await as('user_a')(deleteDraft, { meet: MEET, expectedDraft: NOW + 1 })).toEqual({ deleted: true });
    expect(await as('user_a')(draft, { meet: MEET })).toBeNull();
  });

  it('accepts a repeat of the save it already holds, and refuses competing saves and late requests, including across deletion and recreation in the same millisecond', async () => {
    const { as, rows } = server();
    const call = as('user_a');
    const work = { meet: MEET, options: options(), edits: [] };
    const create = { ...work, expectedDraft: null };
    const blue = { ...work, options: { ...options(), platforms: ['Red', 'Blue'] }, expectedDraft: NOW };
    await call(saveDraft, create);
    await call(saveDraft, blue);
    expect(await call(saveDraft, blue)).toEqual({ meet: MEET, updatedAt: NOW + 1 });
    expect(rows('schedule_drafts')).toMatchObject([{ updatedAt: NOW + 1 }]);
    for (const args of [create, { ...work, edits: [{ kind: 'swapSessions', session: 1, withSession: 2 }], expectedDraft: NOW }]) {
      expect(await failureOf(call(saveDraft, args))).toMatchObject({ status: 409 });
    }
    expect(await failureOf(call(deleteDraft, { meet: MEET, expectedDraft: NOW }))).toMatchObject({ status: 409 });
    expect(rows('schedule_drafts').map((r) => (r.options as { platforms: string[] }).platforms)).toEqual([['Red', 'Blue']]);
    await call(deleteDraft, { meet: MEET, expectedDraft: NOW + 1 });
    expect(await call(drafts)).toEqual([]);
    expect(await call(draft, { meet: MEET, withRevision: true })).toEqual({ saved: null, revision: NOW + 2 });
    for (const args of [create, blue]) expect(await failureOf(call(saveDraft, args))).toMatchObject({ status: 409 });
    await call(saveDraft, { ...work, expectedDraft: NOW + 2 });
    expect(await failureOf(call(saveDraft, blue))).toMatchObject({ status: 409 });
    expect(await call(drafts)).toEqual([{ meet: MEET, updatedAt: NOW + 3 }]);
  });

  it.each([
    ['saveDraft', saveDraft, ['expectedDraft']],
    ['deleteDraft', deleteDraft, ['expectedDraft']],
    ['publish', publish, ['expectedDraft', 'expectedPublication', 'previewHash']],
  ])('%s is refused without what the browser last saw', (_, write, revisions) => {
    const args = JSON.parse((write as unknown as { exportArgs(): string }).exportArgs()) as { value: Record<string, { optional: boolean }> };
    expect(revisions.map((name) => [name, args.value[name]?.optional])).toEqual(revisions.map((name) => [name, false]));
  });

  it('needs sign-in and caps how many a user keeps', async () => {
    const held = Array.from({ length: MAX_DRAFTS_PER_USER }, (_, i) => ({ userId: 'user_a', meet: `Meet ${i}`, options: options(), edits: [], updatedAt: i }));
    const { as } = server({ schedule_drafts: held });
    expect(await failureOf(as(null)(saveDraft, { meet: MEET, options: options(), edits: [] }))).toEqual({ status: 401, error: 'unauthorized' });
    expect(await failureOf(as(null)(drafts))).toEqual({ status: 401, error: 'unauthorized' });
    expect(await failureOf(as('user_a')(saveDraft, { meet: MEET, options: options(), edits: [], expectedDraft: null }))).toEqual({
      status: 429,
      error: `at most ${MAX_DRAFTS_PER_USER} saved schedules; delete one first`,
      max: MAX_DRAFTS_PER_USER,
    });
  });
});

describe('load bookkeeping', () => {
  const claimOf = (answer: unknown) => (answer as { claim: string }).claim;

  it('reuses a load of the same event finished within the cooldown, but not a failed one', async () => {
    const { as } = server();
    expect(await as(null)(claimLoad, { eventId: '15084' })).toEqual({ claim: expect.any(String) });
    const claim = claimOf(await as(null)(claimLoad, { eventId: '15084' }));
    expect(await as(null)(finishLoad, { claim, meet: MEET })).toBe(NOW);
    expect(await as(null)(claimLoad, { eventId: '15084' })).toEqual({ recentMeet: MEET, loadedAt: NOW });
  });

  it('keeps no trace of a deleted account whose token still works', async () => {
    const { as, rows } = server({ deleted_users: [{ userId: 'user_gone', deletedAt: NOW - 1 }] });
    expect(await failureOf(as(null)(claimLoad, { eventId: '15084', userId: 'user_gone' }))).toMatchObject({ status: 403 });
    expect(await failureOf(as(null)(claimSearch, { userId: 'user_gone' }))).toMatchObject({ status: 403 });
    expect([...rows('schedule_builder_loads'), ...rows('schedule_builder_searches')]).toEqual([]);
  });

  it('finishes a load whose claim went with its account', async () => {
    const { as, rows } = server();
    expect(await as(null)(finishLoad, { claim: 'schedule_builder_loads:gone', meet: MEET })).toBe(NOW);
    expect(rows('schedule_builder_loads')).toEqual([]);
  });

  it('loads again after the cooldown', async () => {
    const { as } = server({ schedule_builder_loads: [{ eventId: '15084', meet: MEET, loadedAt: NOW - LOAD_COOLDOWN_MS - 1 }] });
    expect(await as(null)(claimLoad, { eventId: '15084' })).toEqual({ claim: expect.any(String) });
  });

  it('counts a finished load once against the hourly cap', async () => {
    const { as, rows } = server();
    for (let i = 0; i < SIGNED_OUT_LOADS_PER_HOUR; i++) await as(null)(finishLoad, { claim: claimOf(await as(null)(claimLoad, { eventId: `e${i}` })), meet: `Meet ${i}` });
    expect(rows('schedule_builder_loads')).toHaveLength(SIGNED_OUT_LOADS_PER_HOUR);
    expect(await failureOf(as(null)(claimLoad, { eventId: 'one more' }))).toMatchObject({ status: 429 });
  });

  it('caps signed-out loads an hour in one shared pool, and prunes day-old rows', async () => {
    const recent = Array.from({ length: SIGNED_OUT_LOADS_PER_HOUR }, (_, i) => ({ eventId: `e${i}`, meet: '', loadedAt: NOW - i }));
    const old = { eventId: 'old', meet: 'Old', loadedAt: NOW - 2 * 24 * 60 * 60 * 1000 };
    const { as, rows } = server({ schedule_builder_loads: [old, ...recent] });
    expect(await failureOf(as(null)(claimLoad, { eventId: '15084' }))).toEqual({
      status: 429,
      error: 'MeetCal is loading many meets right now; sign in or try again in a few minutes',
      max: SIGNED_OUT_LOADS_PER_HOUR,
    });
    expect(rows('schedule_builder_loads').some((r) => r.eventId === 'old')).toBe(false);
  });

  it('gives each signed-in user their own hourly loads, apart from the signed-out pool', async () => {
    const signedOut = Array.from({ length: SIGNED_OUT_LOADS_PER_HOUR }, (_, i) => ({ eventId: `e${i}`, meet: '', loadedAt: NOW - i }));
    const ann = Array.from({ length: USER_LOADS_PER_HOUR - 1 }, (_, i) => ({ eventId: `a${i}`, meet: '', loadedAt: NOW - i, userId: 'ann' }));
    const { as, rows } = server({ schedule_builder_loads: [...signedOut, ...ann] });
    expect(await as(null)(claimLoad, { eventId: 'ann last', userId: 'ann' })).toEqual({ claim: expect.any(String) });
    expect(await failureOf(as(null)(claimLoad, { eventId: 'ann over', userId: 'ann' }))).toEqual({
      status: 429,
      error: `you can load ${USER_LOADS_PER_HOUR} meets an hour; try again later`,
      max: USER_LOADS_PER_HOUR,
    });
    expect(await as(null)(claimLoad, { eventId: 'bob first', userId: 'bob' })).toEqual({ claim: expect.any(String) });
    expect(rows('schedule_builder_loads').filter((r) => r.userId === 'ann')).toHaveLength(USER_LOADS_PER_HOUR);
  });
});

describe('reading the pasted URL', () => {
  it('takes a Sport80 entries page and gives its event and canonical URL', () => {
    expect(sport80LinkOf(' https://usaweightlifting.sport80.com/public/events/15084/entries/22001?tab=1 ')).toEqual({
      eventId: '15084',
      entriesUrl: 'https://usaweightlifting.sport80.com/public/events/15084/entries/22001',
    });
  });

  it.each([
    'https://usaweightlifting.sport80.com/public/events/15084',
    'https://usaweightlifting.sport80.com/public/events/15084/?bl=locator',
    'https://usaweightlifting.sport80.com/public/wizard/e/15084',
  ])("takes the meet's page or registration link %s, whose entries list is found later", (url) => {
    expect(sport80LinkOf(url)).toEqual({ eventId: '15084', entriesUrl: null });
  });

  it.each([
    ['usaweightlifting.sport80.com/public/events/15084/entries/22001?tab=1', 'https://usaweightlifting.sport80.com/public/events/15084/entries/22001'],
    [' usaweightlifting.sport80.com/public/events/15084 ', null],
    ['usaweightlifting.sport80.com/public/wizard/e/15084?ref=email', null],
  ])('reads %s, typed without https://, as the same link', (url, entriesUrl) => {
    expect(sport80LinkOf(url)).toEqual({ eventId: '15084', entriesUrl });
  });

  it.each([
    ['not a url', "paste the meet's Sport80 link, like https://usaweightlifting.sport80.com/public/events/12345, or its entries list"],
    ['https://example.com/public/events/1/entries/2', 'the URL must be a usaweightlifting.sport80.com meet page or entries list'],
    ['https://example.com/public/events/15084', 'the URL must be a usaweightlifting.sport80.com meet page or entries list'],
    ['example.com/public/events/15084', 'the URL must be a usaweightlifting.sport80.com meet page or entries list'],
    ...['/public/events', '/public/events/abc', '/public/events/15084/results', '/public/wizard/e/', '/public/wizard/x/15084', '/public/rankings'].map((path) => [
      `https://usaweightlifting.sport80.com${path}`,
      'that page is not a Sport80 meet page or entries list; open the meet on Sport80 and copy its URL from the address bar',
    ]),
  ])('refuses %s', async (url, error) => {
    expect(await failureOf(Promise.resolve().then(() => sport80LinkOf(url)))).toEqual({ status: 400, error });
  });

  it("explains why a listed event can't be stored", () => {
    const row = { id: '15084', name: 'Turkey Cup', address: null, subtitle: '11/21/2026 - 11/21/2026', isEvent: true, entriesUrl: null };
    expect(listedMeetProblem([row], '15084')).toEqual({ row });
    expect(listedMeetProblem([row], '999')).toEqual({ problem: "Sport80 doesn't list this event as upcoming, so MeetCal can't add it" });
    expect(listedMeetProblem([{ ...row, subtitle: 'TBC' }], '15084')).toEqual({ problem: "MeetCal couldn't read this meet's dates on Sport80" });
    expect(listedMeetProblem([{ ...row, name: 'ADAPTIVE ATHLETES - Cup' }], '15084')).toEqual({ problem: "MeetCal doesn't build schedules for adaptive events yet" });
  });
});

describe('entry targets from the builder', () => {
  const add = (store: ReturnType<typeof server>, url: string) => store.as(null)(addFromBuilder, { label: 'Meet', url });

  it('adds a target once and leaves an existing one alone', async () => {
    const store = server({ entry_targets: [{ label: 'Kept', url: 'u1' }] });
    await add(store, 'u1');
    await add(store, 'u2');
    expect(store.rows('entry_targets').map((r) => [r.label, r.url])).toEqual([
      ['Kept', 'u1'],
      ['Meet', 'u2'],
    ]);
  });

  it('refuses a new target past its share of the entries job, leaving room for the synced meets', async () => {
    const store = server({ entry_targets: Array.from({ length: BUILDER_TARGETS_MAX }, (_, i) => ({ label: `T${i}`, url: `u${i}` })) });
    expect(await failureOf(add(store, 'new'))).toEqual({
      status: 429,
      error: 'MeetCal is following as many meets as it can right now; try again in a few days',
      max: BUILDER_TARGETS_MAX,
    });
    expect(await add(store, 'u0')).toBeUndefined();
  });
});

describe('load', () => {
  const URL = 'https://usaweightlifting.sport80.com/public/events/15084/entries/22001';
  const listedRow = { id: '15084', name: 'Turkey Cup', address: 'Gym, 1 Main St, Saint Joseph, Missouri, United States of America, 64501', subtitle: '03/06/2027 - 03/06/2027' };
  const listing = { total: 1, data: [listedRow] };
  const entry = { memberId: '123456', name: 'Ann Lifter', age: 30, club: 'Club', gender: 'Female', weightClass: '58', entryTotal: 80 };
  const functions: Record<string, unknown> = {
    'scheduleBuilder:claimLoad': claimLoad,
    'scheduleBuilder:finishLoad': finishLoad,
    'scheduleBuilder:claimSearch': claimSearch,
    'scrapers/queries:entriesMeet': entriesMeet,
    'ingest:upsertMeets': upsertMeets,
    'scrapers/entryTargets:addFromBuilder': addFromBuilder,
    'ingest:upsertEntryAthletes': upsertEntryAthletes,
    'ingest:recordSport80Entrants': recordSport80Entrants,
  };

  function actionServer(seed: Record<string, Record<string, unknown>[]> = {}, identity: Record<string, unknown> | null = null, broken: Record<string, () => Promise<unknown>> = {}) {
    const store = fakeMutationCtx(seed);
    const run = (fn: unknown, args: Args) => {
      const instead = broken[getFunctionName(fn as never)];
      if (instead) return instead();
      const registered = functions[getFunctionName(fn as never)];
      if (!registered) throw new Error(`no test handler for ${getFunctionName(fn as never)}`);
      return handlerOf<Args>(registered)(store.ctx, args);
    };
    const ctx = { ...store.ctx, auth: { getUserIdentity: async () => identity }, runQuery: run, runMutation: run };
    return { ...store, load: (url: string) => handlerOf<Args>(load)(ctx, { url }), search: (query: string) => handlerOf<Args>(search)(ctx, { query }) };
  }

  const SLOW = { status: 504, error: 'Sport80 is slow right now; try again in a minute' };

  async function afterTheBudget(work: Promise<unknown>, budgetMs: number) {
    const answer = failureOf(work);
    await jest.advanceTimersByTimeAsync(budgetMs);
    return answer;
  }

  function withMovingClock() {
    (Date.now as jest.Mock).mockRestore();
    jest.useFakeTimers({ now: NOW });
  }

  beforeEach(() => {
    mockReadTitle.mockReset().mockResolvedValue('Turkey Cup');
    mockReadEntries.mockReset().mockImplementation(async (_ctx, _url, meet) => [{ ...entry, meet }]);
    fetchJsonMock.mockReset().mockResolvedValue(listing);
  });

  it('stores a new meet with its event id, follows its entries and stores them, then reuses them within the cooldown', async () => {
    const store = actionServer();
    expect(await store.load(URL)).toEqual({ meet: 'Turkey Cup', refreshed: true, checkedAt: NOW, nextCheckAt: NOW + LOAD_COOLDOWN_MS });
    expect(store.rows('meets').map((m) => [m.name, m.sourceId, m.startDate, m.timeZone])).toEqual([['Turkey Cup', '15084', '2027-03-06', 'America/Chicago']]);
    expect(store.rows('entry_targets').map((t) => t.url)).toEqual([URL]);
    expect(store.rows('athletes').map((a) => a.name)).toEqual(['Ann Lifter']);
    expect(await store.load(`${URL}?bl=locator`)).toEqual({ meet: 'Turkey Cup', refreshed: false, checkedAt: NOW, nextCheckAt: NOW + LOAD_COOLDOWN_MS });
    expect(mockReadTitle).toHaveBeenCalledTimes(1);
  });

  it('uses a meet already stored under the event id without reading the listing', async () => {
    const store = actionServer({ meets: [{ ...meetRow, name: 'Stored Cup' }] });
    expect(await store.load(URL)).toMatchObject({ meet: 'Stored Cup', refreshed: true });
    expect(fetchJsonMock).not.toHaveBeenCalled();
  });

  const OVER = { status: 409, error: 'this meet is over, so its schedule can no longer be built' };

  it('refuses a completed meet', async () => {
    const store = actionServer({ meets: [{ ...meetRow, status: 'completed' }] });
    expect(await failureOf(store.load(URL))).toEqual(OVER);
    expect(fetchJsonMock).not.toHaveBeenCalled();
  });

  describe('a title a finished meet with no event id has (#878)', () => {
    const { sourceId: _sourceId, ...withoutId } = meetRow;
    const finishedOn = (date: string) => ({ ...withoutId, name: 'Turkey Cup', startDate: date, endDate: date, status: 'completed' });

    it("stores the listed event as a meet of its own when its dates are another edition's, however lately the last one finished", async () => {
      const store = actionServer({ meets: [finishedOn('2026-08-01')] });
      expect(await store.load(URL)).toMatchObject({ meet: 'Turkey Cup (USAW)', refreshed: true });
      expect(store.rows('meets').map((m) => [m.name, m.startDate, m.status, m.sourceId])).toEqual([
        ['Turkey Cup', '2026-08-01', 'completed', undefined],
        ['Turkey Cup (USAW)', '2027-03-06', 'upcoming', '15084'],
      ]);
    });

    it('refuses an event listed within the days of the same edition, and leaves the finished meet as it was', async () => {
      const store = actionServer({ meets: [finishedOn('2026-10-01')] });
      const before = store.rows('meets');
      expect(await failureOf(store.load(URL))).toEqual(OVER);
      expect(store.rows('meets')).toEqual(before);
    });

    it('refuses an event Sport80 no longer lists as upcoming', async () => {
      fetchJsonMock.mockResolvedValue({ total: 0, data: [] });
      const store = actionServer({ meets: [finishedOn('2026-08-01')] });
      expect(await failureOf(store.load(URL))).toEqual(OVER);
    });
  });

  it("says why when Sport80's entries change too much to store on their own", async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const stored = Array.from({ length: 10 }, (_, i) => athlete(`Lifter ${i}`, 'Women', '58', 70 + i));
    const store = actionServer({ meets: [meetRow], athletes: stored });
    expect(await failureOf(store.load(URL))).toEqual({
      status: 409,
      error: "the meet's entries changed more than MeetCal updates on its own; they'll be checked by hand. Try again later",
    });
  });

  describe("from the meet's page", () => {
    const MEET_PAGE = 'https://usaweightlifting.sport80.com/public/events/15084';
    const WIZARD = 'https://usaweightlifting.sport80.com/public/wizard/e/15084?x=1';
    const UPCOMING = 'https://usaweightlifting.sport80.com/api/public/widget/data/new/1?p=0&i=20&l=&d=10&f=&s=';
    const entryList = { type: 'internal', url: `${URL}?bl=`, text: 'Entry List' };
    const enterNow = { type: 'internal', url: 'https://usaweightlifting.sport80.com/public/wizard/e/15084', text: 'Enter Now' };
    const listedWith = (actions: unknown[]) => ({ total: 1, data: [{ ...listedRow, is_event: true, actions }] });

    beforeEach(() => {
      fetchJsonMock.mockResolvedValue(listedWith([enterNow, entryList]));
    });

    it.each([MEET_PAGE, WIZARD, 'usaweightlifting.sport80.com/public/events/15084'])(
      'takes the entries list of %s from its row in the upcoming listing, reading the listing once',
      async (link) => {
        const store = actionServer();
        expect(await store.load(link)).toMatchObject({ meet: 'Turkey Cup', refreshed: true });
        expect(fetchJsonMock.mock.calls).toEqual([[UPCOMING, { signal: expect.any(AbortSignal) }]]);
        expect(mockReadTitle.mock.calls).toEqual([[URL, 'none']]);
        expect(mockReadEntries.mock.calls.map(([, ...asked]) => asked)).toEqual([[URL, 'Turkey Cup', 'none']]);
        expect(store.rows('entry_targets').map((t) => t.url)).toEqual([URL]);
        expect(store.rows('schedule_builder_loads').map((row) => [row.eventId, row.meet])).toEqual([['15084', 'Turkey Cup']]);
      },
    );

    it('shares the cooldown with the entries link of the same event', async () => {
      const store = actionServer();
      await store.load(URL);
      expect(await store.load(MEET_PAGE)).toMatchObject({ meet: 'Turkey Cup', refreshed: false });
      expect(await store.load(WIZARD)).toMatchObject({ meet: 'Turkey Cup', refreshed: false });
      expect(fetchJsonMock).toHaveBeenCalledTimes(1);
      expect(mockReadTitle).toHaveBeenCalledTimes(1);
    });

    it('refuses an event Sport80 does not list as upcoming', async () => {
      const store = actionServer();
      expect(await failureOf(store.load('https://usaweightlifting.sport80.com/public/events/999'))).toEqual({
        status: 422,
        error: "Sport80 doesn't list this event as upcoming, so MeetCal can't add it",
      });
      expect(mockReadTitle).not.toHaveBeenCalled();
    });

    it.each([
      ['no entries action', listedWith([enterNow])],
      ["only another event's entries list", listedWith([{ ...entryList, url: 'https://usaweightlifting.sport80.com/public/events/14189/entries/21081?bl=' }])],
      ['no actions', listing],
    ])('says Sport80 shows no entry list yet when the listed row has %s', async (_, answer) => {
      fetchJsonMock.mockResolvedValue(answer);
      const store = actionServer();
      expect(await failureOf(store.load(MEET_PAGE))).toEqual({ status: 422, error: "Sport80 doesn't show a public entry list for this meet yet" });
      expect(mockReadTitle).not.toHaveBeenCalled();
    });

    it('answers 502 when the listing fails or answers something else', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const store = actionServer();
      fetchJsonMock.mockRejectedValueOnce(new Error('GET widget failed with 500'));
      expect(await failureOf(store.load(MEET_PAGE))).toEqual({ status: 502, error: 'Sport80 did not answer; try again in a minute' });
      fetchJsonMock.mockResolvedValueOnce({ total: 1, data: 'nope' });
      expect(await failureOf(store.load(MEET_PAGE))).toEqual({ status: 502, error: 'Sport80 did not answer; try again in a minute' });
      expect(mockReadTitle).not.toHaveBeenCalled();
    });
  });

  describe('within its time budget', () => {
    afterEach(() => jest.useRealTimers());

    it(`answers 504 once Sport80 has taken ${LOAD_BUDGET_MS / 1000} seconds, leaving the claim open for the next try`, async () => {
      withMovingClock();
      mockReadTitle.mockReturnValueOnce(new Promise(() => {}));
      const store = actionServer();
      expect(await afterTheBudget(store.load(URL), LOAD_BUDGET_MS)).toEqual(SLOW);
      expect(store.rows('schedule_builder_loads').map((row) => row.meet)).toEqual(['']);
      jest.useRealTimers();
      expect(await store.load(URL)).toMatchObject({ meet: 'Turkey Cup', refreshed: true });
    });

    it('stops before the next Sport80 read once an earlier one used up the budget', async () => {
      mockReadTitle.mockImplementationOnce(async () => {
        (Date.now as jest.Mock).mockReturnValue(NOW + LOAD_BUDGET_MS);
        return 'Turkey Cup';
      });
      const store = actionServer();
      expect(await failureOf(store.load(URL))).toEqual(SLOW);
      expect(mockReadEntries).not.toHaveBeenCalled();
    });

    it('asks Sport80 for no further page of a search it has answered 504', async () => {
      withMovingClock();
      const full = Array.from({ length: 20 }, (_, i) => ({ ...listedRow, id: String(i), is_event: false }));
      let answerFirstPage: (page: unknown) => void = () => {};
      fetchJsonMock.mockReset().mockReturnValueOnce(new Promise((resolve) => (answerFirstPage = resolve)));
      expect(await afterTheBudget(actionServer().search('Turkey Cup'), SEARCH_BUDGET_MS)).toEqual(SLOW);
      expect(fetchJsonMock.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
      answerFirstPage({ total: 40, data: full });
      await jest.advanceTimersByTimeAsync(1000);
      expect(fetchJsonMock).toHaveBeenCalledTimes(1);
    });

    it('answers 504, not 502, when its timer fires before the clock shows the budget spent', async () => {
      withMovingClock();
      const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      jest.spyOn(Date, 'now').mockReturnValue(NOW);
      mockReadTitle.mockReturnValueOnce(new Promise(() => {}));
      expect(await afterTheBudget(actionServer().load(URL), LOAD_BUDGET_MS)).toEqual(SLOW);
      expect(logged).not.toHaveBeenCalled();
    });

    it('answers 504 when Sport80 fails only after the budget is spent', async () => {
      const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      mockReadTitle.mockImplementationOnce(async () => {
        (Date.now as jest.Mock).mockReturnValue(NOW + LOAD_BUDGET_MS);
        throw new Error('timeout');
      });
      expect(await failureOf(actionServer().load(URL))).toEqual(SLOW);
      expect(logged).not.toHaveBeenCalled();
    });

    const answersAfter = <T,>(ms: number, value: T) => () => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

    it('answers 504 when the listing hangs, and cancels its request', async () => {
      withMovingClock();
      fetchJsonMock.mockReset().mockReturnValue(new Promise(() => {}));
      expect(await afterTheBudget(Promise.race([actionServer().load(URL), answersAfter(1.5 * LOAD_BUDGET_MS, 'still waiting')()]), 2 * LOAD_BUDGET_MS)).toEqual(SLOW);
      expect(fetchJsonMock.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
    });

    it('answers 504 when the entries hang', async () => {
      withMovingClock();
      mockReadEntries.mockReset().mockReturnValue(new Promise(() => {}));
      expect(await afterTheBudget(Promise.race([actionServer().load(URL), answersAfter(1.5 * LOAD_BUDGET_MS, 'still waiting')()]), 2 * LOAD_BUDGET_MS)).toEqual(SLOW);
    });

    it('shares one budget between the reads of a load', async () => {
      withMovingClock();
      mockReadTitle.mockImplementation(answersAfter(0.6 * LOAD_BUDGET_MS, 'Turkey Cup'));
      mockReadEntries.mockReset().mockImplementation(answersAfter(0.6 * LOAD_BUDGET_MS, []));
      const answer = failureOf(actionServer({ meets: [meetRow] }).load(URL));
      await jest.advanceTimersByTimeAsync(2 * LOAD_BUDGET_MS);
      expect(await answer).toEqual(SLOW);
    });

    it('counts the listing toward the same budget as the reads after it', async () => {
      withMovingClock();
      const entryList = { type: 'internal', url: `${URL}?bl=`, text: 'Entry List' };
      fetchJsonMock.mockReset().mockImplementation(answersAfter(0.6 * LOAD_BUDGET_MS, { total: 1, data: [{ ...listedRow, is_event: true, actions: [entryList] }] }));
      mockReadTitle.mockImplementation(answersAfter(0.6 * LOAD_BUDGET_MS, 'Turkey Cup'));
      const answer = failureOf(actionServer().load('https://usaweightlifting.sport80.com/public/events/15084'));
      await jest.advanceTimersByTimeAsync(2 * LOAD_BUDGET_MS);
      expect(await answer).toEqual(SLOW);
      expect(mockReadTitle).toHaveBeenCalledTimes(1);
      expect(mockReadEntries).not.toHaveBeenCalled();
    });

    it('shares one budget between the pages of a search', async () => {
      withMovingClock();
      const full = Array.from({ length: 20 }, (_, i) => ({ ...listedRow, id: String(i) }));
      fetchJsonMock.mockReset().mockImplementation(answersAfter(0.6 * SEARCH_BUDGET_MS, { total: 40, data: full }));
      const answer = failureOf(actionServer().search('Turkey Cup'));
      await jest.advanceTimersByTimeAsync(2 * SEARCH_BUDGET_MS);
      expect(await answer).toEqual(SLOW);
    });

    it(`answers 504 when a search takes ${SEARCH_BUDGET_MS / 1000} seconds`, async () => {
      withMovingClock();
      fetchJsonMock.mockReset().mockReturnValueOnce(new Promise(() => {}));
      expect(await afterTheBudget(actionServer().search('Turkey Cup'), SEARCH_BUDGET_MS)).toEqual(SLOW);
    });
  });

  it('counts a failed load toward the limit, since it still read Sport80', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    fetchJsonMock.mockResolvedValue({ total: 0, data: [] });
    const store = actionServer();
    for (let i = 0; i < SIGNED_OUT_LOADS_PER_HOUR; i++) {
      expect(await failureOf(store.load(`https://usaweightlifting.sport80.com/public/events/9${i}`))).toMatchObject({ status: 422 });
    }
    expect(await failureOf(store.load('https://usaweightlifting.sport80.com/public/events/999'))).toMatchObject({ status: 429 });
  });

  it("records a signed-in caller's load under their Clerk user, and a MeetCal token's in the signed-out pool", async () => {
    const clerk = actionServer({}, { subject: 'ann', issuer: 'https://clerk.meetcal.app' });
    await clerk.load(URL);
    expect(clerk.rows('schedule_builder_loads').map((r) => r.userId)).toEqual(['ann']);
    process.env.CONVEX_SITE_URL = 'https://site.example';
    try {
      const cli = actionServer({}, { subject: 'bob', issuer: 'https://site.example' });
      await cli.load(URL);
      expect(cli.rows('schedule_builder_loads').map((r) => r.userId)).toEqual([undefined]);
    } finally {
      delete process.env.CONVEX_SITE_URL;
    }
  });

  it.each(['scheduleBuilder:claimLoad', 'scrapers/queries:entriesMeet', 'ingest:upsertMeets', 'scrapers/entryTargets:addFromBuilder', 'ingest:recordSport80Entrants', 'scheduleBuilder:finishLoad'])(
    'fails with the error of %s itself when that call fails',
    async (name) => {
      const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const failed = new Error(`${name} failed`);
      const store = actionServer({}, null, { [name]: () => Promise.reject(failed) });
      await expect(store.load(URL)).rejects.toBe(failed);
      expect(logged).not.toHaveBeenCalled();
    },
  );

  it('fails with an error naming the event when the meet it stored cannot be read back', async () => {
    const store = actionServer({}, null, { 'scrapers/queries:entriesMeet': async () => null });
    const failure: unknown = await store.load(URL).catch((error: unknown) => error);
    expect(String(failure)).toBe('Error: scheduleBuilder load: event 15084 was stored but cannot be read back');
  });

  it('reads the listing once for both the entries list and the meet it stores, and neither again after it fails', async () => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    fetchJsonMock.mockRejectedValue(new Error('GET widget failed with 500'));
    expect(await failureOf(actionServer().load(URL))).toEqual({ status: 502, error: 'Sport80 did not answer; try again in a minute' });
    expect(fetchJsonMock).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls).toEqual([['scheduleBuilder load: GET widget failed with 500']]);
  });

  it('stores nothing of the entries, and does not count the load as finished, when they cannot be read', async () => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockReadEntries.mockRejectedValueOnce(new Error('Turkey Cup: read 90 rows (90 distinct) of 100'));
    const store = actionServer();
    expect(await failureOf(store.load(URL))).toEqual({ status: 502, error: 'Sport80 did not answer; try again in a minute' });
    expect(store.rows('athletes')).toEqual([]);
    expect(store.rows('schedule_builder_loads').map((row) => row.meet)).toEqual(['']);
    expect(logged.mock.calls).toEqual([['scheduleBuilder load: Turkey Cup: read 90 rows (90 distinct) of 100']]);
  });

  it('finishes the load of a meet with no entries yet without touching the stored ones', async () => {
    mockReadEntries.mockResolvedValueOnce([]);
    const untouched = () => Promise.reject(new Error('no entries to store'));
    const store = actionServer({}, null, { 'ingest:upsertEntryAthletes': untouched, 'ingest:recordSport80Entrants': untouched });
    expect(await store.load(URL)).toMatchObject({ meet: 'Turkey Cup', refreshed: true });
  });

  it('logs why the entries were not stored, and leaves the claim open', async () => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = actionServer({}, null, { 'ingest:upsertEntryAthletes': () => Promise.reject(new Error('would drop 9 of 10')) });
    expect(await failureOf(store.load(URL))).toMatchObject({ status: 409 });
    expect(logged.mock.calls).toEqual([['scheduleBuilder load (Turkey Cup): would drop 9 of 10']]);
    expect(store.rows('schedule_builder_loads').map((row) => row.meet)).toEqual(['']);
  });

  it('says why a listed event a finished meet has the title of cannot be stored', async () => {
    const { sourceId: _sourceId, ...withoutId } = meetRow;
    fetchJsonMock.mockResolvedValue({ total: 1, data: [{ ...listedRow, subtitle: 'TBD' }] });
    const store = actionServer({ meets: [{ ...withoutId, name: 'Turkey Cup', startDate: '2026-08-01', endDate: '2026-08-01', status: 'completed' }] });
    expect(await failureOf(store.load(URL))).toEqual({ status: 422, error: "Sport80 hasn't set this meet's dates yet" });
  });

  it('adds no target for a completed meet', async () => {
    const store = actionServer({ meets: [{ ...meetRow, status: 'completed' }] });
    await failureOf(store.load(URL));
    expect(store.rows('entry_targets')).toEqual([]);
  });

  it('answers a load within the cooldown with the stored name', async () => {
    const store = actionServer({ meets: [{ ...meetRow, name: 'Stored Cup' }] });
    await store.load(URL);
    expect(await store.load(URL)).toMatchObject({ meet: 'Stored Cup', refreshed: false });
  });

  it('fails with the error of the identity check itself, claiming nothing', async () => {
    const failed = new Error('auth failed');
    const ctx = { ...fakeMutationCtx({}).ctx, auth: { getUserIdentity: () => Promise.reject(failed) }, runMutation: jest.fn() };
    await expect(handlerOf<Args>(load)(ctx, { url: URL })).rejects.toBe(failed);
    await expect(handlerOf<Args>(search)(ctx, { query: 'Turkey' })).rejects.toBe(failed);
    expect(ctx.runMutation).not.toHaveBeenCalled();
  });

  it('logs a failed search as a search', async () => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    fetchJsonMock.mockReset().mockRejectedValue(new Error('GET widget failed with 500'));
    await failureOf(actionServer().search('Turkey'));
    expect(logged.mock.calls).toEqual([['scheduleBuilder search: GET widget failed with 500']]);
  });

  it('answers 502 when Sport80 does not answer, and lets the next try load', async () => {
    mockReadTitle.mockRejectedValueOnce(new Error('timeout'));
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = actionServer();
    expect(await failureOf(store.load(URL))).toEqual({ status: 502, error: 'Sport80 did not answer; try again in a minute' });
    expect(await store.load(URL)).toMatchObject({ meet: 'Turkey Cup', refreshed: true });
  });
});

describe('search', () => {
  const LISTING = 'https://usaweightlifting.sport80.com/api/public/widget/data/new/1';
  const event = (id: number, extra: Record<string, unknown> = {}) => ({
    id: String(id),
    is_event: true,
    name: `Cup ${id}`,
    subtitle: '11/21/2026 - 11/22/2026',
    address: `Gym, 1 Main St, Town ${id}, Missouri, United States of America, 64504`,
    actions: [
      { url: `https://usaweightlifting.sport80.com/public/wizard/e/${id}`, text: 'Enter Now' },
      { url: `https://usaweightlifting.sport80.com/public/events/${id}/entries/${id + 1}?bl=`, text: 'Entry List' },
    ],
    ...extra,
  });
  const pages = (total: number, rows: unknown[][]) =>
    fetchJsonMock.mockReset().mockImplementation(async (url) => ({ total, data: rows[Number(new URL(url).searchParams.get('p'))] ?? [] }));

  function searchServer(seed: Record<string, Record<string, unknown>[]> = {}, identity: Record<string, unknown> | null = null) {
    const store = fakeMutationCtx(seed);
    const ctx = {
      ...store.ctx,
      auth: { getUserIdentity: async () => identity },
      runMutation: (_fn: unknown, args: Args) => handlerOf<Args>(claimSearch)(store.ctx, args),
    };
    return { ...store, search: (query: string) => handlerOf<Args>(search)(ctx, { query }) };
  }

  it("lists Sport80's upcoming events by name, with their dates, place and entries list when they have one, skipping rows without an event id", async () => {
    pages(4, [
      [
        event(15084),
        event(15090, { actions: [{ url: 'https://usaweightlifting.sport80.com/public/wizard/e/15090', text: 'Enter Now' }], subtitle: 'TBD', address: null }),
        event(15091, { is_event: false }),
        event(15092, { subtitle: '12/05/2026', address: 'Arena, 2 Rue, Paris, France, 75001' }),
        event(15094, { id: null }),
      ],
    ]);
    expect(await searchServer().search('  Turkey Cup ')).toEqual({
      results: [
        {
          eventId: '15084',
          name: 'Cup 15084',
          startDate: '2026-11-21',
          endDate: '2026-11-22',
          place: 'Town 15084, Missouri',
          entriesUrl: 'https://usaweightlifting.sport80.com/public/events/15084/entries/15085',
        },
        { eventId: '15090', name: 'Cup 15090', startDate: '', endDate: '', place: '', entriesUrl: null },
        {
          eventId: '15092',
          name: 'Cup 15092',
          startDate: '2026-12-05',
          endDate: '2026-12-05',
          place: 'Paris, France',
          entriesUrl: 'https://usaweightlifting.sport80.com/public/events/15092/entries/15093',
        },
      ],
      truncated: false,
    });
    expect(fetchJsonMock.mock.calls).toEqual([[`${LISTING}?p=0&i=20&l=&d=10&f=&s=Turkey%20Cup`, { signal: expect.any(AbortSignal) }]]);
  });

  it(`answers at most ${MAX_SEARCH_RESULTS} events from ${MAX_SEARCH_PAGES} pages, and says when there were more`, async () => {
    const page = (from: number) => Array.from({ length: 20 }, (_, i) => event(from + i));
    pages(100, [page(1000), page(2000), page(3000)]);
    const answer = (await searchServer().search('Open')) as { results: { eventId: string }[]; truncated: boolean };
    expect(answer.results.map((r) => r.eventId)).toEqual(page(1000).map((r) => r.id));
    expect(answer.truncated).toBe(true);
    expect(fetchJsonMock).toHaveBeenCalledTimes(MAX_SEARCH_PAGES);
  });

  it('fills from the next page what non-events left out, and is not truncated once every match is read', async () => {
    const first = Array.from({ length: 20 }, (_, i) => event(1000 + i, i < 5 ? { is_event: false } : {}));
    pages(25, [first, Array.from({ length: 5 }, (_, i) => event(2000 + i))]);
    const answer = (await searchServer().search('Open')) as { results: unknown[]; truncated: boolean };
    expect(answer).toMatchObject({ truncated: false });
    expect(answer.results).toHaveLength(20);
  });

  it.each([
    ['ab', `type at least ${MIN_SEARCH_LENGTH} characters of the meet's name`],
    ['   ', `type at least ${MIN_SEARCH_LENGTH} characters of the meet's name`],
    ['x'.repeat(MAX_SEARCH_LENGTH + 1), `a meet name is at most ${MAX_SEARCH_LENGTH} characters`],
  ])('refuses %j before asking Sport80 or counting it', async (query, error) => {
    pages(0, []);
    const store = searchServer();
    expect(await failureOf(store.search(query))).toMatchObject({ status: 400, error });
    expect(fetchJsonMock).not.toHaveBeenCalled();
    expect(store.rows('schedule_builder_searches')).toEqual([]);
  });

  it(`takes ${MAX_SEARCH_LENGTH} characters`, async () => {
    pages(0, [[]]);
    expect(await searchServer().search('x'.repeat(MAX_SEARCH_LENGTH))).toEqual({ results: [], truncated: false });
  });

  it(`caps signed-out searches at ${SIGNED_OUT_SEARCHES_PER_HOUR} an hour in one shared pool, and prunes day-old rows`, async () => {
    pages(0, [[]]);
    const recent = Array.from({ length: SIGNED_OUT_SEARCHES_PER_HOUR - 1 }, (_, i) => ({ searchedAt: NOW - i }));
    const store = searchServer({ schedule_builder_searches: [{ searchedAt: NOW - 2 * 24 * 60 * 60 * 1000 }, ...recent] });
    expect(await store.search('Turkey')).toEqual({ results: [], truncated: false });
    expect(await failureOf(store.search('Turkey'))).toEqual({
      status: 429,
      error: 'MeetCal is searching Sport80 a lot right now; sign in or try again in a few minutes',
      max: SIGNED_OUT_SEARCHES_PER_HOUR,
    });
    expect(store.rows('schedule_builder_searches')).toHaveLength(SIGNED_OUT_SEARCHES_PER_HOUR);
    expect(fetchJsonMock).toHaveBeenCalledTimes(1);
  });

  it(`gives a signed-in user ${USER_SEARCHES_PER_HOUR} searches an hour of their own, even when the signed-out pool is spent`, async () => {
    pages(0, [[]]);
    const signedOut = Array.from({ length: SIGNED_OUT_SEARCHES_PER_HOUR }, (_, i) => ({ searchedAt: NOW - i }));
    const ann = Array.from({ length: USER_SEARCHES_PER_HOUR - 1 }, (_, i) => ({ searchedAt: NOW - i, userId: 'ann' }));
    const store = searchServer({ schedule_builder_searches: [...signedOut, ...ann] }, { subject: 'ann', issuer: 'https://clerk.meetcal.app' });
    expect(await store.search('Turkey')).toEqual({ results: [], truncated: false });
    expect(await failureOf(store.search('Turkey'))).toEqual({
      status: 429,
      error: `you can search Sport80 ${USER_SEARCHES_PER_HOUR} times an hour; try again later`,
      max: USER_SEARCHES_PER_HOUR,
    });
    expect(await failureOf(searchServer({ schedule_builder_searches: signedOut }).search('Turkey'))).toMatchObject({ status: 429 });
  });

  it('answers 502 when Sport80 fails or answers something else', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    fetchJsonMock.mockReset().mockRejectedValueOnce(new Error('GET widget failed with 500')).mockResolvedValueOnce({ total: 1, data: 'nope' });
    const store = searchServer();
    expect(await failureOf(store.search('Turkey'))).toEqual({ status: 502, error: 'Sport80 did not answer; try again in a minute' });
    expect(await failureOf(store.search('Turkey'))).toEqual({ status: 502, error: 'Sport80 did not answer; try again in a minute' });
  });
});
