import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';
import { ConvexError } from 'convex/values';
import { fakeServer } from '../../convex-tests/support/server';
import { MAX_SAVED_SESSIONS_PER_USER } from '../../convex/lib/requestLimits';
import { deleteSavedSession, deleteSavedSessions, putSavedSession, savedSessions } from '../../convex/users';
import type { LiftResult } from '@/data/types/athletes';
import { setApiTransportForTests } from '@/lib/api/transport';
import { getSavedSessionsOutboxKey, outboxFlushed } from '@/lib/saved-sessions-outbox';
import { createSerialQueue } from '@/lib/saved-sessions-queue';
import { createSavedSessionsCache, type SavedSession, sessionsCommitted, storedSessions } from '@/lib/saved-sessions-store';
import { deferred } from '@/test-support/async';
import { itemAt } from '@/test-support/checked-access';
import { fetchSavedSessions, readStoredSessions } from '@/test-support/promised';
import { flushOutbox, markResetPending, markSessionDelete, markSessionPut, readOutbox } from '@/test-support/promised-outbox';
import { loadSavedSessions, removeSession, saveAllFromAthletes, saveSession } from '@/test-support/promised-saved-sessions';
import { apiFailure } from '@/test-support/recording-transport';

jest.mock('@/lib/posthog', () => ({ posthog: { capture: jest.fn() } }));
jest.mock('@/lib/database/latest-schedule', () => ({
  latestSchedule: () => jest.requireActual<typeof import('effect/Effect')>('effect/Effect').succeed({ schedule: [] }),
}));
jest.mock('@/utils/watchBridge', () => ({ hasWatchBridge: () => true }));

const userId = 'test-athlete';
const token = `header.${Buffer.from(JSON.stringify({ sub: userId })).toString('base64url')}.sig`;
const meet = 'Example Open';
const handlers: Record<string, unknown> = {
  'users:savedSessions': savedSessions,
  'users:putSavedSession': putSavedSession,
  'users:deleteSavedSession': deleteSavedSession,
  'users:deleteSavedSessions': deleteSavedSessions,
};

function installServer(waitOnList?: () => Promise<void>, afterWrite?: () => void) {
  const call = fakeServer().as(userId);
  setApiTransportForTests(async (request) => {
    if (request.kind === 'clock') return Date.now();
    if (request.token !== token) throw new Error('Wrong account');
    const answer = await call(handlers[request.fn], request.args).catch((error: unknown) => {
      throw error instanceof ConvexError ? apiFailure(error.data.status, error.data) : error;
    });
    if (request.fn === 'users:savedSessions') await waitOnList?.();
    else afterWrite?.();
    return answer;
  });
  return call;
}

function device() {
  let visible: SavedSession[] = [];
  const store = {
    cache: createSavedSessionsCache(),
    isActive: (owner: string) => owner === userId,
    publish: (next: SavedSession[]) => { visible = next; },
  };
  const getToken = async () => token;
  const deps = {
    store, userId, getToken, verified: true, queue: createSerialQueue(),
    readStoredSessions: (force = false) => storedSessions(store, userId, force),
    commitSessions: (next: SavedSession[]) => sessionsCommitted(store, userId, next),
    isActive: store.isActive,
    publishPending: store.publish,
    reloadWithoutPruning: () => {},
    syncOutbox: () => outboxFlushed(userId, getToken),
    refreshPendingCount: () => Effect.void,
    pruneStartedSessions: Effect.void,
    unconfirmedEdits: new Map(),
    setAuthExpired: jest.fn(), setIsLoading: jest.fn(), setSyncFailed: jest.fn(),
  };
  return {
    ...deps,
    list: () => visible,
    load: () => loadSavedSessions(deps),
    bulk: (count: number, start = 1) => saveAllFromAthletes(deps, Array.from({ length: count }, (_, i): LiftResult => ({
      name: `Person ${start + i}`, memberId: String(start + i), age: 21, club: 'Club', adaptive: false,
      weightClass: '69', entryTotal: 100, gender: 'Women',
      session: { number: start + i, platform: 'Red', date: '2099-06-20', startTime: '9:00 AM' },
    })), meet),
  };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  installServer();
});

afterEach(() => {
  setApiTransportForTests(null);
  jest.restoreAllMocks();
});

it.each(['save', 'remove', 'reset'])('refetches after a %s retry overtakes a list read and a tablet has saved', async (op) => {
  const fetching = deferred();
  const release = deferred();
  let reads = 0;
  let loseReply = false;
  const call = installServer(async () => {
    if (++reads === 2) {
      fetching.resolve();
      await release.promise;
    }
  }, () => {
    if (loseReply) throw new Error('reply lost after server commit');
  });
  const phone = device();
  await phone.load();
  await phone.bulk(1);
  const first = itemAt(phone.list(), 0);
  const loading = phone.load();
  await fetching.promise;
  if (op === 'save') await markSessionPut(userId, { ...first, notes: 'phone' });
  else if (op === 'remove') await markSessionDelete(userId, first.id, meet);
  else await markResetPending(userId, meet);
  loseReply = true;
  expect(await flushOutbox(userId, phone.getToken)).toMatchObject({ remaining: 1 });
  await call(putSavedSession, {
    sessionId: first.id, device: 'tablet-id', rev: 1, meet, session_number: 1, platform: 'Red',
    date: first.date, start_time: first.startTime, notes: 'tablet',
  });
  loseReply = false;
  expect(await flushOutbox(userId, phone.getToken)).toMatchObject({ remaining: 0 });
  release.resolve();
  await loading;
  expect(reads).toBe(3);
  expect(phone.list()).toMatchObject([{ id: first.id, notes: 'tablet' }]);
  expect(await readStoredSessions(device().store, userId)).toMatchObject([{ id: first.id, notes: 'tablet' }]);
});

it('re-reads a stale list when deliveries overtake the replay log', async () => {
  const fetching = deferred();
  const release = deferred();
  let reads = 0;
  installServer(async () => {
    if (++reads === 2) {
      fetching.resolve();
      await release.promise;
    }
  });
  const phone = device();
  await phone.load();
  const loading = phone.load();
  await fetching.promise;
  const count = 201;
  await expect(phone.bulk(count)).resolves.toEqual({ total: count, saved: count });
  release.resolve();
  await loading;
  expect(phone.list()).toHaveLength(count);
  expect(await readStoredSessions(device().store, userId)).toHaveLength(count);
  expect(await fetchSavedSessions(token)).toHaveLength(count);
});

const sessionNumbered = (number: number): SavedSession => ({
  id: `Example-Open-${number}-Red`, meet, sessionNumber: number, platform: 'Red',
  weightClass: '69', startTime: '9:00 AM', weighInTime: '7:00 AM', date: '2099-06-20',
});

it('sends every save made while earlier ones are still being sent', async () => {
  const count = 12;
  let next = 2;
  const phone = device();
  installServer(undefined, () => {
    if (next <= count) void markSessionPut(userId, sessionNumbered(next++)).then(() => flushOutbox(userId, phone.getToken));
  });
  await markSessionPut(userId, sessionNumbered(1));
  expect(await flushOutbox(userId, phone.getToken)).toMatchObject({ delivered: count, remaining: 0 });
  expect(await fetchSavedSessions(token)).toHaveLength(count);
});

it('keeps the edits of both phones when one was restored from the other’s backup', async () => {
  const { getToken } = device();
  await markSessionPut(userId, sessionNumbered(1));
  await flushOutbox(userId, getToken);
  const backup = await AsyncStorage.getItem(getSavedSessionsOutboxKey(userId));
  await AsyncStorage.setItem(getSavedSessionsOutboxKey(userId), backup ?? '');
  await markSessionPut(userId, sessionNumbered(3));
  const waitingOnRestored = await AsyncStorage.getItem(getSavedSessionsOutboxKey(userId));

  await AsyncStorage.setItem(getSavedSessionsOutboxKey(userId), backup ?? '');
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  for (const number of [2, 4]) {
    await markSessionPut(userId, sessionNumbered(number));
    await flushOutbox(userId, getToken);
  }

  await AsyncStorage.setItem(getSavedSessionsOutboxKey(userId), waitingOnRestored ?? '');
  expect(await flushOutbox(userId, getToken)).toMatchObject({ delivered: 1, remaining: 0 });
  expect((await fetchSavedSessions(token)).map((row) => row.session_number).sort()).toEqual([1, 2, 3, 4]);
});

it('sends every save made while the sign-in token was slow', async () => {
  const count = 8;
  let next = 2;
  await markSessionPut(userId, sessionNumbered(1));
  const slowToken = async () => {
    if (next <= count) await markSessionPut(userId, sessionNumbered(next++));
    return token;
  };
  expect(await flushOutbox(userId, slowToken)).toMatchObject({ delivered: count, remaining: 0 });
});

it('keeps and sends what the server lacks when the stored queue is unreadable, and takes the server’s copy of the rest', async () => {
  const call = installServer();
  const phone = device();
  await phone.load();
  await saveSession(phone, { ...sessionNumbered(1), notes: 'phone' });
  await call(putSavedSession, {
    sessionId: sessionNumbered(1).id, device: 'tablet-id', rev: 1, meet, session_number: 1, platform: 'Red', notes: 'tablet',
  });
  const offline = { ...phone, syncOutbox: () => Effect.succeed(null) };
  await saveSession(offline, sessionNumbered(2));
  await AsyncStorage.setItem(getSavedSessionsOutboxKey(userId), '{"sessions":{');
  await saveSession(offline, sessionNumbered(3));

  const restarted = device();
  await restarted.load();

  const expected = [[1, 'tablet'], [2, null], [3, null]];
  expect((await fetchSavedSessions(token)).map((row) => [row.session_number, row.notes]).sort()).toEqual(expected);
  expect(restarted.list().map((row) => [row.sessionNumber, row.notes ?? null]).sort()).toEqual(expected);
  expect(await readOutbox(userId)).toMatchObject({ sessions: {}, resets: {} });
  expect((await readOutbox(userId)).lostChanges).toBeUndefined();

  await removeSession(restarted, sessionNumbered(2).id);
  await restarted.load();
  expect(restarted.list().map((row) => row.sessionNumber).sort()).toEqual([1, 3]);
});

it.each([
  ['save', (queue: Record<string, object>) => ({ ...queue, sessions: { ...queue.sessions, [sessionNumbered(2).id]: { op: 'move', rev: 1 } } })],
  ['reset', (queue: Record<string, object>) => ({ ...queue, sessions: {}, resets: { 'Another Open': 'soon' } })],
  ['replaced edit', (queue: Record<string, object>) => ({ ...queue, sessions: {}, displaced: [{ by: 1 }] })],
  ['list of saves', (queue: Record<string, object>) => ({ ...queue, sessions: 'gone' })],
])('sends what the server lacks when one unsent %s is unreadable', async (_kind, damage) => {
  const phone = device();
  await phone.load();
  const offline = { ...phone, syncOutbox: () => Effect.succeed(null) };
  await saveSession(offline, sessionNumbered(1));
  await saveSession(offline, sessionNumbered(2));
  const key = getSavedSessionsOutboxKey(userId);
  const queue = JSON.parse(await AsyncStorage.getItem(key) ?? '') as Record<string, object>;
  await AsyncStorage.setItem(key, JSON.stringify(damage(queue)));

  const restarted = device();
  await restarted.load();

  expect((await fetchSavedSessions(token)).map((row) => row.session_number).sort()).toEqual([1, 2]);
  expect(restarted.list().map((row) => row.sessionNumber).sort()).toEqual([1, 2]);
  expect((await readOutbox(userId)).lostChanges).toBeUndefined();
});

it('keeps a recovered session the server refuses on the device, unsent', async () => {
  const call = installServer();
  for (let number = 1; number <= MAX_SAVED_SESSIONS_PER_USER; number += 1) {
    await call(putSavedSession, {
      sessionId: sessionNumbered(number).id, device: 'tablet-id', rev: number, meet, session_number: number, platform: 'Red',
    });
  }
  const phone = device();
  await saveSession({ ...phone, syncOutbox: () => Effect.succeed(null) }, sessionNumbered(1000));
  await AsyncStorage.setItem(getSavedSessionsOutboxKey(userId), '{"sessions":{');

  const restarted = device();
  await restarted.load();

  expect(restarted.list()).toHaveLength(MAX_SAVED_SESSIONS_PER_USER + 1);
  expect(restarted.list().some(({ sessionNumber }) => sessionNumber === 1000)).toBe(true);
  expect(await readOutbox(userId)).toMatchObject({ sessions: { [sessionNumbered(1000).id]: { adopted: 'refused' } } });
  expect(await flushOutbox(userId, restarted.getToken)).toMatchObject({ delivered: 0, remaining: 0 });
});

it('lists the other saved sessions when one stored row has no usable session number', async () => {
  const row = { session_id: 'a', meet, session_number: 1, platform: 'Red', athlete_names: [], updated_at: 1 };
  setApiTransportForTests(async () => ({ sessions: [{ ...row, session_id: 'old', session_number: 0 }, row] }));
  expect((await fetchSavedSessions(token)).map((saved) => saved.session_id)).toEqual(['a']);
});
