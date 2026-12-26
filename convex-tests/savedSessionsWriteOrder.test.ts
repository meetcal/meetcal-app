import { deleteSavedSession, deleteSavedSessions, putSavedSession, SAVED_SESSION_WRITE_ORDER_PRUNE_BATCH, SAVED_SESSION_WRITE_ORDER_TTL_MS, savedSessions } from '../convex/users';
import { fakeDb, handlerOf } from './support/fakeDb';
import { statusOf } from './support/errors';
import { MAX_SAVED_SESSIONS_PER_USER } from '../convex/lib/requestLimits';

const USER = 'user_1';
const MEET = 'Spring Open';
const OTHER_MEET = 'Fall Classic';
const PHONE = 'phone-install-1';
const TABLET = 'tablet-install-2';
const T0 = Date.UTC(2026, 9, 12, 12);

type Revision = { device?: unknown; rev?: unknown; ackThrough?: unknown };
type Args = Record<string, unknown>;

function server(seed: Record<string, Record<string, unknown>[]> = {}) {
  const store = fakeDb(seed);
  let now = T0;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  const ctx = { db: store.db, auth: { getUserIdentity: async () => ({ subject: USER }) } };
  const call = (fn: unknown, args: Args) => handlerOf<Args>(fn)(ctx, args) as Promise<Record<string, unknown>>;
  return {
    ...store,
    advance: (ms: number) => {
      now += ms;
    },
    put: (sessionId: string, notes: string, revision: Revision = {}, meet = MEET) =>
      call(putSavedSession, { sessionId, meet, session_number: 1, platform: 'Red', notes, ...revision }),
    unsave: (sessionId: string, revision: Revision = {}) => call(deleteSavedSession, { sessionId, ...revision }),
    reset: (meet: string | undefined, revision: Revision = {}) => call(deleteSavedSessions, { meet, ...revision }),
    list: async () => {
      const { sessions } = (await handlerOf(savedSessions)(ctx, {})) as { sessions: { session_id: string; notes: string | null }[] };
      return sessions.map((row) => `${row.session_id}:${row.notes}`);
    },
  };
}

const at = (device: string, rev: number) => ({ device, rev });

afterEach(() => {
  jest.restoreAllMocks();
});

describe('saved-session write ordering', () => {
  it('ignores a save from the same install that lands after its later unsave, and answers success', async () => {
    const s = server();
    await s.put('a', 'v1', at(PHONE, 1));
    await s.unsave('a', at(PHONE, 3));
    const late = await s.put('a', 'v2', at(PHONE, 2));

    expect(late).toMatchObject({ session_id: 'a', superseded: true });
    expect(typeof late.updated_at).toBe('number');
    expect(await s.list()).toEqual([]);
  });

  it('ignores an unsave that lands after a later save from the same install', async () => {
    const s = server();
    await s.put('a', 'v2', at(PHONE, 5));
    const late = await s.unsave('a', at(PHONE, 4));

    expect(late).toEqual({ deleted: false, superseded: true });
    expect(await s.list()).toEqual(['a:v2']);
  });

  it('ignores a resent copy of a write it already applied', async () => {
    const s = server();
    await s.put('a', 'v1', at(PHONE, 1));
    await s.put('a', 'v2', at(TABLET, 1));
    expect(await s.put('a', 'v1', at(PHONE, 1))).toMatchObject({ superseded: true });
    expect(await s.list()).toEqual(['a:v2']);
    expect(s.rows('saved_session_revisions')).toHaveLength(2);
  });

  it('ignores a save from before a reset of its meet, or of every meet, that lands after it', async () => {
    const s = server();
    await s.reset(MEET, at(PHONE, 5));
    expect(await s.put('a', 'old', at(PHONE, 4))).toMatchObject({ superseded: true });
    await s.put('b', 'other meet', at(PHONE, 3), OTHER_MEET);
    expect(await s.list()).toEqual(['b:other meet']);

    await s.reset(undefined, at(PHONE, 9));
    expect(await s.put('c', 'old', at(PHONE, 8), OTHER_MEET)).toMatchObject({ superseded: true });
    expect(await s.list()).toEqual([]);
  });

  it('ignores an unsave from before a reset of the session\'s meet', async () => {
    const s = server();
    await s.reset(MEET, at(PHONE, 5));
    await s.put('a', 'from the tablet', at(TABLET, 1));
    expect(await s.unsave('a', at(PHONE, 4))).toEqual({ deleted: false, superseded: true });
    expect(await s.list()).toEqual(['a:from the tablet']);
  });

  it('treats a revision already consumed by a reset as stale, including an exact replay', async () => {
    const s = server();
    await s.reset(MEET, at(PHONE, 5));
    expect(await s.put('a', 'same rev', at(PHONE, 5))).toMatchObject({ superseded: true });
    expect(await s.list()).toEqual([]);
  });

  it('records an unsave of a session a reset already removed, so an older save stays out', async () => {
    const s = server();
    await s.put('a', 'v1', at(PHONE, 1));
    await s.reset(MEET, at(PHONE, 5));
    expect(await s.unsave('a', at(PHONE, 4))).toEqual({ deleted: false });
    expect(s.rows('saved_session_revisions')).toEqual([expect.objectContaining({ sessionId: 'a', rev: 4 })]);
    expect(await s.put('a', 'older', at(PHONE, 3))).toMatchObject({ superseded: true });
    expect(await s.list()).toEqual([]);
  });

  it("does not re-run a reset whose reply was lost, so another install's save in between stays", async () => {
    const s = server();
    await s.reset(MEET, at(PHONE, 5));
    await s.put('a', 'tablet', at(TABLET, 1));
    expect(await s.reset(MEET, at(PHONE, 5))).toEqual({ deleted_count: 0, superseded: true });
    expect(await s.list()).toEqual(['a:tablet']);
  });

  it.each([MEET, undefined])('protects a newer tablet save from a stale reset of %s after many other resets', async (scope) => {
    const s = server({
      saved_session_resets: Array.from({ length: MAX_SAVED_SESSIONS_PER_USER }, (_, i) => ({
        userId: USER, device: PHONE, meet: `Earlier ${i}`, rev: i + 1, updatedAt: T0,
      })),
    });
    const revision = MAX_SAVED_SESSIONS_PER_USER + 2;
    await s.reset(MEET, at(PHONE, revision));
    await s.put('a', 'tablet', at(TABLET, 1));
    await s.put('b', 'another meet', at(TABLET, 2), OTHER_MEET);

    await s.reset(scope, at(PHONE, scope ? revision : revision - 1));

    expect((await s.list()).sort()).toEqual(scope ? ['a:tablet', 'b:another meet'] : ['a:tablet']);
  });

  it('keeps the second device’s changes when the phone retries an unanswered save and delete', async () => {
    const s = server();
    await s.put('a', 'phone', at(PHONE, 8));
    await s.unsave('b', at(PHONE, 9));
    await s.unsave('a', at(TABLET, 1));
    await s.put('b', 'tablet', at(TABLET, 2));
    await s.unsave('b', at(PHONE, 9));
    await s.put('a', 'phone', at(PHONE, 8));
    expect(await s.list()).toEqual(['b:tablet']);
  });

  it('does not let a reset land after a newer reset of its meet, or of every meet, from the same install', async () => {
    const s = server();
    await s.reset(MEET, at(PHONE, 7));
    await s.put('a', 'tablet', at(TABLET, 1));
    expect(await s.reset(MEET, at(PHONE, 4))).toEqual({ deleted_count: 0, superseded: true });

    expect(await s.list()).toEqual(['a:tablet']);

    await s.reset(undefined, at(PHONE, 9));
    await s.put('b', 'tablet', at(TABLET, 2), OTHER_MEET);
    expect(await s.reset(OTHER_MEET, at(PHONE, 8))).toEqual({ deleted_count: 0, superseded: true });
    expect(await s.list()).toEqual(['b:tablet']);
  });

  it("keeps a late reset of every meet out of the meets the install has reset since", async () => {
    const s = server();
    await s.reset(MEET, at(PHONE, 6));
    await s.put('a', 'tablet', at(TABLET, 1));
    await s.put('b', 'tablet', at(TABLET, 2), OTHER_MEET);
    expect(await s.reset(undefined, at(PHONE, 3))).toEqual({ deleted_count: 1, superseded: true });
    expect(await s.list()).toEqual(['a:tablet']);
  });

  it('applies a newer write from the same install', async () => {
    const s = server();
    await s.unsave('a', at(PHONE, 2));
    await s.put('a', 'v3', at(PHONE, 3));
    expect(await s.list()).toEqual(['a:v3']);
    await s.put('a', 'v4', at(PHONE, 4));
    expect(await s.list()).toEqual(['a:v4']);

    await s.reset(MEET, at(PHONE, 5));
    await s.put('a', 'v6', at(PHONE, 6));
    expect(await s.list()).toEqual(['a:v6']);
  });

  it('keeps a session the install saved after a reset that lands late', async () => {
    const s = server();
    await s.put('old', 'v1', at(PHONE, 1));
    await s.put('new', 'v1', at(PHONE, 7));
    await s.put('tablet', 'v1', at(TABLET, 50));
    await s.put('legacy', 'v1');

    const result = await s.reset(MEET, at(PHONE, 6));

    expect(result).toEqual({ deleted_count: 3, superseded: true });
    expect(await s.list()).toEqual(['new:v1']);
  });

  it('applies a write from another install whatever its rev', async () => {
    const s = server();
    await s.unsave('a', at(PHONE, 9));
    await s.put('a', 'tablet', at(TABLET, 1));
    expect(await s.list()).toEqual(['a:tablet']);

    await s.reset(MEET, at(PHONE, 20));
    await s.put('b', 'tablet', at(TABLET, 2));
    expect(await s.list()).toEqual(['b:tablet']);
  });

  it('applies a write without a revision (an older app) as it arrives', async () => {
    const s = server();
    await s.unsave('a', at(PHONE, 9));
    await s.put('a', 'old app');
    expect(await s.list()).toEqual(['a:old app']);
    await s.unsave('a');
    expect(await s.list()).toEqual([]);
    await s.put('a', 'old app again');
    await s.reset(MEET);
    expect(await s.list()).toEqual([]);
    expect(s.rows('saved_session_revisions')).toEqual([expect.objectContaining({ sessionId: 'a', device: PHONE, rev: 9 })]);
    expect(s.rows('saved_session_resets')).toEqual([]);
  });

  it('applies a write to a session saved before ordering existed (no revision stored)', async () => {
    const s = server({
      saved_sessions: [
        { userId: USER, sessionId: 'a', meet: MEET, sessionNumber: 1, platform: 'Red', athleteNames: [], notes: 'pre-ordering', updatedAt: 1 },
      ],
    });
    await s.put('a', 'v1', at(PHONE, 1));
    expect(await s.list()).toEqual(['a:v1']);
  });

  it('lists a session with a legacy duplicate row once, newest row first', async () => {
    const row = { userId: USER, meet: MEET, sessionNumber: 1, platform: 'Red', athleteNames: [] };
    const s = server({
      saved_sessions: [
        { ...row, sessionId: 'a', notes: 'older', updatedAt: 1 },
        { ...row, sessionId: 'a', notes: 'newer', updatedAt: 2 },
        { ...row, sessionId: 'b', notes: 'only', updatedAt: 1 },
      ],
    });
    expect(await s.list()).toEqual(['a:newer', 'b:only']);
  });

  it('keeps tombstones out of the list', async () => {
    const s = server();
    await s.put('a', 'v1', at(PHONE, 1));
    await s.put('b', 'v1', at(PHONE, 2));
    await s.unsave('a', at(PHONE, 3));

    expect(await s.list()).toEqual(['b:v1']);
    expect(s.rows('saved_sessions').map((row) => row.sessionId)).toEqual(['b']);
  });

  it('does not count tombstones toward the saved-session cap', async () => {
    const s = server({
      saved_sessions: Array.from({ length: MAX_SAVED_SESSIONS_PER_USER - 1 }, (_, i) => ({
        userId: USER,
        sessionId: `kept${i}`,
        meet: MEET,
        sessionNumber: 1,
        platform: 'Red',
        athleteNames: [],
        updatedAt: 1,
      })),
    });
    for (let i = 0; i < 5; i += 1) await s.unsave(`gone${i}`, at(PHONE, i + 1));
    expect(await statusOf(s.put('last', 'v1', at(PHONE, 10)))).toBe('ok');
    expect(await statusOf(s.put('over', 'v1', at(PHONE, 11)))).toBe(400);
  });

  it.each([MEET, undefined])('still ignores a replayed %s reset after a week offline', async (scope) => {
    const s = server();
    await s.reset(scope, at(PHONE, 1));
    s.advance(7 * 86_400_000 + 1);
    await s.put('a', 'tablet', at(TABLET, 1));
    expect(await s.reset(scope, at(PHONE, 1))).toEqual({ deleted_count: 0, superseded: true });
    expect(await s.list()).toEqual(['a:tablet']);
  });

  it('drops only this install’s acknowledged records, once a delayed copy can no longer land', async () => {
    const s = server();
    await s.unsave('old', at(PHONE, 1));
    await s.reset(OTHER_MEET, at(PHONE, 2));
    await s.unsave('waiting', at(PHONE, 4));
    await s.unsave('tablet', at(TABLET, 1));
    s.advance(SAVED_SESSION_WRITE_ORDER_TTL_MS + 1);
    await s.unsave('recent', at(PHONE, 3));
    await s.put('a', 'v5', { ...at(PHONE, 5), ackThrough: 3 });

    expect(s.rows('saved_session_revisions').map((row) => row.sessionId).sort()).toEqual(['a', 'recent', 'tablet', 'waiting']);
    expect(s.rows('saved_session_resets')).toEqual([]);
  });

  it('ignores a delayed copy of an acknowledged write that lands after a newer one', async () => {
    const s = server();
    await s.put('a', 'v1', at(PHONE, 1));
    await s.unsave('a', { ...at(PHONE, 2), ackThrough: 1 });
    await s.put('b', 'v1', { ...at(PHONE, 3), ackThrough: 2 });
    expect(await s.put('a', 'v1', at(PHONE, 1))).toMatchObject({ superseded: true });
    expect(await s.list()).toEqual(['b:v1']);
  });

  it('applies a write to another session below the acknowledged revision, as from a phone restored from a backup', async () => {
    const s = server();
    await s.put('a', 'v1', { ...at(PHONE, 9), ackThrough: 8 });
    await s.put('restored', 'v1', at(PHONE, 5));
    expect((await s.list()).sort()).toEqual(['a:v1', 'restored:v1']);
  });

  it('keeps unacknowledged revisions across long delays and independent out-of-order requests', async () => {
    const s = server();
    await s.put('a', 'phone', at(PHONE, 1));
    await s.unsave('b', at(PHONE, 2));
    s.advance(30 * 86_400_000);
    await s.put('a', 'tablet', at(TABLET, 1));
    await s.put('b', 'tablet', at(TABLET, 2));
    await s.put('four', 'later', { ...at(PHONE, 4), ackThrough: 0 });
    await s.put('three', 'earlier', { ...at(PHONE, 3), ackThrough: 0 });
    await s.put('a', 'phone', at(PHONE, 1));
    await s.unsave('b', at(PHONE, 2));
    expect((await s.list()).sort()).toEqual(['a:tablet', 'b:tablet', 'four:later', 'three:earlier']);
  });

  it('prunes at most a batch per write, so a write never scans a backlog', async () => {
    const expired = T0 - SAVED_SESSION_WRITE_ORDER_TTL_MS - 1;
    const backlog = SAVED_SESSION_WRITE_ORDER_PRUNE_BATCH + 8;
    const s = server({
      saved_session_revisions: Array.from({ length: backlog }, (_, i) => ({
        userId: USER,
        sessionId: `s${i}`,
        device: PHONE,
        rev: i + 1,
        updatedAt: expired,
      })),
    });

    await s.put('a', 'v1', { ...at(PHONE, 1000), ackThrough: 999 });
    expect(s.rows('saved_session_revisions')).toHaveLength(backlog - SAVED_SESSION_WRITE_ORDER_PRUNE_BATCH + 1);
    await s.put('a', 'v2', { ...at(PHONE, 1001), ackThrough: 1000 });
    expect(s.rows('saved_session_revisions')).toEqual([expect.objectContaining({ sessionId: 'a', rev: 1001 })]);
  });

  it('only touches the caller\'s own records', async () => {
    const s = server({
      saved_session_revisions: [{ userId: 'someone_else', sessionId: 'a', device: PHONE, rev: 99, updatedAt: 0 }],
      saved_session_resets: [{ userId: 'someone_else', device: PHONE, meet: null, rev: 99, updatedAt: 0 }],
    });
    await s.put('a', 'mine', at(PHONE, 1));
    expect(await s.list()).toEqual(['a:mine']);
    expect(s.rows('saved_session_revisions').filter((row) => row.userId === 'someone_else')).toHaveLength(1);
    expect(s.rows('saved_session_resets')).toHaveLength(1);
  });

  it.each<[string, Revision]>([
    ['an acknowledgement without a device', { ackThrough: 1 }],
    ['a negative acknowledgement', { device: PHONE, rev: 4, ackThrough: -1 }],
    ['an acknowledgement of this write', { device: PHONE, rev: 4, ackThrough: 4 }],
    ['a fractional acknowledgement', { device: PHONE, rev: 4, ackThrough: 1.5 }],
    ['a device without a rev', { device: PHONE }],
    ['a rev without a device', { rev: 1 }],
    ['a blank device', { device: '  ', rev: 1 }],
    ['a device over 64 characters', { device: 'x'.repeat(65), rev: 1 }],
    ['a rev of 0', { device: PHONE, rev: 0 }],
    ['a fractional rev', { device: PHONE, rev: 1.5 }],
    ['a rev as text', { device: PHONE, rev: '1' }],
    ['a device that is not text', { device: 7, rev: 1 }],
  ])('refuses %s with a 400 on every write', async (_, revision) => {
    const s = server();
    expect(await statusOf(s.put('a', 'v1', revision))).toBe(400);
    expect(await statusOf(s.unsave('a', revision))).toBe(400);
    expect(await statusOf(s.reset(MEET, revision))).toBe(400);
  });

  it('reads null device and rev as absent', async () => {
    const s = server();
    expect(await statusOf(s.put('a', 'v1', { device: null, rev: null }))).toBe('ok');
    expect(s.rows('saved_session_revisions')).toEqual([]);
  });
});
