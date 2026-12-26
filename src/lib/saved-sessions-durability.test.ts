import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { fakeServer } from '../../convex-tests/support/server';
import { deleteSavedSession, deleteSavedSessions, putSavedSession, savedSessions } from '../../convex/users';
import type { LiftResult } from '@/data/types/athletes';
import { fetchSavedSessions } from '@/lib/api/saved-sessions-api';
import { setApiTransportForTests } from '@/lib/api/transport';
import { removeSession, resetAllSessions, saveAllFromAthletes, saveSession } from '@/lib/saved-sessions-actions';
import { loadSavedSessionsFor } from '@/lib/saved-sessions-load';
import { countPendingWrites, flushOutbox, markResetPending, markSessionDelete, markSessionPut, readOutbox } from '@/lib/saved-sessions-outbox';
import { forgetInstall } from '@/lib/saved-sessions-install';
import { createSerialQueue } from '@/lib/saved-sessions-queue';
import { damagedKeyOf, getSavedSessionsOutboxKey, getSessionCommitKey, getSessionEditTimesKey } from '@/lib/saved-sessions-storage';
import {
  commitStoredSessions, createSavedSessionsCache, publishStoredSessions, readStoredSessions, type SavedSession,
} from '@/lib/saved-sessions-store';
import { readSessionEditTimes } from '@/lib/session-edit-times';
import { deferred } from '@/test-support/async';
import { itemAt } from '@/test-support/checked-access';
import { failNextWriteOf, storedItem } from '@/test-support/stored';
import { getSavedSessionsKey } from '@/utils/session';

jest.mock('expo-secure-store', () => jest.requireActual('@/test-support/chaos').createChaosSecureStore());
jest.mock('@/lib/posthog', () => ({ posthog: { capture: jest.fn() } }));
jest.mock('@/lib/database/latest-schedule', () => ({ readLatestSchedule: async () => ({ schedule: [] }) }));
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
    const answer = await call(handlers[request.fn], request.args);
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
    readStoredSessions: (force = false) => readStoredSessions(store, userId, force),
    commitSessions: (next: SavedSession[]) => commitStoredSessions(store, userId, next),
    publishSessions: (owner: string, next: SavedSession[]) => publishStoredSessions(store, owner, next),
    syncOutbox: () => flushOutbox(userId, getToken),
    refreshPendingCount: async () => {},
    pruneStartedSessions: async () => {},
    setAuthExpired: jest.fn(), setIsLoading: jest.fn(), setSyncFailed: jest.fn(),
  };
  return {
    ...deps,
    list: () => visible,
    load: () => loadSavedSessionsFor(deps),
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

it.each(['save', 'remove', 'reset meet', 'reset all', 'batch'])('a failed %s cannot sync after restart', async (operation) => {
  const phone = device();
  await phone.load();
  expect(await phone.bulk(3)).toEqual({ total: 3, saved: 3 });
  const before = await fetchSavedSessions(token);
  const shown = phone.list();
  const first = itemAt(shown, 0);
  failNextWriteOf(getSessionCommitKey(userId));
  switch (operation) {
    case 'save':
      expect(await saveSession(phone, { ...first, notes: 'new' })).toBe(false);
      break;
    case 'remove':
      expect(await removeSession(phone, first.id)).toBe(false);
      break;
    case 'batch':
      expect(await phone.bulk(3, 4)).toEqual({ total: 3, saved: 0 });
      break;
    default:
      expect(await resetAllSessions(phone, operation === 'reset all' ? undefined : meet)).toBe(false);
  }
  expect(phone.list()).toEqual(shown);
  const restarted = device();
  await restarted.load();
  expect(restarted.list().map((row) => row.id)).toEqual(shown.map((row) => row.id));
  expect(await fetchSavedSessions(token)).toEqual(before);
  expect(countPendingWrites(await readOutbox(userId))).toBe(0);
});

it.each(['partial write', 'cleanup', 'lost projection', 'lost cleanup'])('recovers the entire committed edit after interrupted %s', async (fault) => {
  const phone = device();
  await phone.load();
  const offline = { ...phone, syncOutbox: async () => null };
  if (fault === 'partial write') {
    jest.mocked(AsyncStorage.setMany).mockImplementationOnce(async (entries) => {
      const key = getSavedSessionsKey(userId);
      await AsyncStorage.setItem(key, entries[key] ?? '');
      throw new Error('interrupted');
    });
  } else if (fault === 'lost projection') {
    jest.mocked(AsyncStorage.setMany).mockResolvedValueOnce(undefined);
  } else if (fault === 'lost cleanup') {
    jest.mocked(AsyncStorage.removeItem).mockResolvedValueOnce(undefined);
  } else {
    jest.mocked(AsyncStorage.removeItem).mockRejectedValueOnce(new Error('interrupted'));
  }
  const session = {
    id: 'Example-Open-1-Red', meet, sessionNumber: 1, platform: 'Red',
    weightClass: '69', startTime: '9:00 AM', weighInTime: '7:00 AM', date: '2099-06-20',
  };
  expect(await saveSession(offline, session, { editedAtMs: 1234 })).toBe(true);
  expect(phone.list()).toEqual([session]);
  expect(storedItem(getSessionCommitKey(userId))).toBeDefined();
  const restarted = device();
  expect(await restarted.readStoredSessions()).toEqual([session]);
  expect((await readSessionEditTimes(userId)).sessions[session.id]).toBe(1234);
  expect(storedItem(getSessionCommitKey(userId))).toBeUndefined();
  await restarted.load();
  expect(restarted.list().map((row) => row.id)).toEqual([session.id]);
  expect(await fetchSavedSessions(token)).toMatchObject([{ session_id: session.id }]);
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
  expect(await phone.syncOutbox()).toMatchObject({ remaining: 1 });
  await call(putSavedSession, {
    sessionId: first.id, device: 'tablet-id', rev: 1, meet, session_number: 1, platform: 'Red',
    date: first.date, start_time: first.startTime, notes: 'tablet',
  });
  loseReply = false;
  expect(await phone.syncOutbox()).toMatchObject({ remaining: 0 });
  release.resolve();
  await loading;
  expect(reads).toBe(3);
  expect(phone.list()).toMatchObject([{ id: first.id, notes: 'tablet' }]);
  expect(await device().readStoredSessions()).toMatchObject([{ id: first.id, notes: 'tablet' }]);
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
  expect(await device().readStoredSessions()).toHaveLength(count);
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
  const firstInstall = (await readOutbox(userId)).device;
  await markSessionPut(userId, sessionNumbered(2));
  const waitingOnFirst = await AsyncStorage.getItem(getSavedSessionsOutboxKey(userId));
  const [key = '', marker = ''] = jest.mocked(SecureStore.setItemAsync).mock.lastCall ?? [];

  await forgetInstall(userId);
  await AsyncStorage.setItem(getSavedSessionsOutboxKey(userId), backup ?? '');
  await markSessionPut(userId, sessionNumbered(3));
  await flushOutbox(userId, getToken);
  expect((await readOutbox(userId)).device).not.toBe(firstInstall);

  await SecureStore.setItemAsync(key, marker);
  await AsyncStorage.setItem(getSavedSessionsOutboxKey(userId), waitingOnFirst ?? '');
  await flushOutbox(userId, getToken);
  expect((await fetchSavedSessions(token)).map((row) => row.session_number).sort()).toEqual([1, 2, 3]);
});

it('keeps the install ID out of backups that restore to another phone', async () => {
  await forgetInstall(userId);
  await markSessionPut(userId, sessionNumbered(1));
  const { device: install } = await readOutbox(userId);
  expect(jest.mocked(SecureStore.setItemAsync).mock.lastCall?.slice(1)).toEqual([
    install, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY },
  ]);
});

it('does not repeat an applied reset whose reply was lost before the app was updated', async () => {
  const { getToken } = device();
  let loseReply = true;
  const call = installServer(undefined, () => {
    if (loseReply) throw new Error('reply lost after server commit');
  });
  await markResetPending(userId, meet);
  const { device: before } = await readOutbox(userId);
  await flushOutbox(userId, getToken);
  await call(putSavedSession, {
    sessionId: 'tablet', device: 'tablet-id', rev: 1, meet, session_number: 1, platform: 'Red', date: '2099-06-20', start_time: '9:00 AM',
  });

  await forgetInstall(userId);
  loseReply = false;
  await markSessionPut(userId, sessionNumbered(2));
  expect(await flushOutbox(userId, getToken)).toMatchObject({ remaining: 0 });
  expect((await fetchSavedSessions(token)).map((row) => row.session_number).sort()).toEqual([1, 2]);
  const after = await readOutbox(userId);
  expect(after.device).not.toBe(before);
  expect(after.inherited).toBeUndefined();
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

it('keeps another meet’s unsent save when one meet is reset with a damaged queue', async () => {
  const phone = device();
  await phone.load();
  const offline = { ...phone, syncOutbox: async () => null };
  const other = { ...sessionNumbered(4), id: 'Other-Open-4-Red', meet: 'Other Open' };
  await saveSession(offline, sessionNumbered(1));
  await saveSession(offline, other);
  await AsyncStorage.setItem(getSavedSessionsOutboxKey(userId), '{"sessions":{');
  expect(await resetAllSessions(phone, meet)).toBe(true);
  expect((await fetchSavedSessions(token)).map((row) => row.session_id)).toEqual([other.id]);
  await phone.load();
  expect(phone.list().map((row) => row.id)).toEqual([other.id]);
});

it('sends no acknowledgement boundary while the install cannot be confirmed', async () => {
  const sent: unknown[] = [];
  setApiTransportForTests(async ({ args }) => { sent.push(args); return { session_id: args.sessionId, updated_at: 1 }; });
  jest.mocked(SecureStore.getItemAsync).mockRejectedValue(new Error('keystore locked'));
  await markSessionPut(userId, sessionNumbered(1));
  await flushOutbox(userId, device().getToken);
  jest.mocked(SecureStore.getItemAsync).mockReset();
  expect(sent).toEqual([expect.not.objectContaining({ ackThrough: expect.anything() })]);
});

it.each([
  ['queue', getSavedSessionsOutboxKey], ['journal', getSessionCommitKey],
])('lets a reset set a damaged %s aside, so saving works again', async (_what, keyOf) => {
  const owner = `damaged-${_what}`;
  const damaged = '{"sessions":{"a":{"op":"nope"}},"resets":{}}';
  await AsyncStorage.setItem(keyOf(owner), damaged);
  const phone = device();
  const deps = {
    ...phone, userId: owner, syncOutbox: async () => null,
    readStoredSessions: (force = false) => readStoredSessions(phone.store, owner, force),
  };
  expect(await saveSession(deps, sessionNumbered(1))).toBe(false);
  expect(await resetAllSessions(deps, meet)).toBe(true);
  expect(await saveSession(deps, sessionNumbered(1))).toBe(true);
  expect(await AsyncStorage.getItem(damagedKeyOf(keyOf(owner)))).toBe(damaged);
});

it('lists the other saved sessions when one stored row has no usable session number', async () => {
  const row = { session_id: 'a', meet, session_number: 1, platform: 'Red', athlete_names: [], updated_at: 1 };
  setApiTransportForTests(async () => ({ sessions: [{ ...row, session_id: 'old', session_number: 0 }, row] }));
  expect((await fetchSavedSessions(token)).map((saved) => saved.session_id)).toEqual(['a']);
});

it.each([
  ['list', '[null]'], ['list', '{}'], ['list', '{'],
  ['outbox', '{"sessions":{},"resets":{"Meet":"lost"}}'], ['outbox', '[]'], ['outbox', '{'],
  ['edits', '{"sessions":{"a":false},"resets":{}}'], ['edits', 'null'], ['edits', '{'],
])('refuses a corrupted pending %s of %s before overwriting intact data', async (field, damage) => {
  const owner = `recovery-${field}-${damage}`;
  const keys = [getSavedSessionsKey(owner), getSavedSessionsOutboxKey(owner), getSessionEditTimesKey(owner)];
  const original = Object.fromEntries(keys.map((key) => [key, 'earlier ' + key]));
  const commit = JSON.stringify({
    list: '[]',
    outbox: JSON.stringify({ sessions: {}, resets: {}, device: 'valid-device', nextRev: 1 }),
    edits: JSON.stringify({ sessions: {}, resets: {} }),
    [field]: damage,
  });
  await AsyncStorage.setMany(original);
  await AsyncStorage.setItem(getSessionCommitKey(owner), commit);
  await expect(readOutbox(owner)).rejects.toThrow();
  expect(await AsyncStorage.getMany(keys)).toEqual(original);
  expect(await AsyncStorage.getItem(getSessionCommitKey(owner))).toBe(commit);
});
