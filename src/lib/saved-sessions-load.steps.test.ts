import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';

import { putSavedSession } from '../../convex/users';
import { setApiTransportForTests } from '@/lib/api/transport';
import { promised } from '@/lib/effects';
import { posthog } from '@/lib/posthog';
import { getOutboxSeededKey, getSavedSessionsOutboxKey, sessionPutQueued } from '@/lib/saved-sessions-outbox';
import { storedSessionsSettled } from '@/lib/saved-sessions-load';
import { fetchSavedSessions, recordSessionEdits } from '@/test-support/promised';
import { markSessionPut, readOutbox } from '@/test-support/promised-outbox';
import { removeSession, saveSession } from '@/test-support/promised-saved-sessions';
import { apiFailure } from '@/test-support/recording-transport';
import { device, installServer, meet, sessionNumbered, token, tokenFor, userId } from '@/test-support/saved-sessions-phone';
import { getSavedSessionsKey } from '@/utils/session';

const mockLatestSchedule = jest.fn(async () => ({ schedule: [] }));
jest.mock('@/lib/posthog', () => ({ posthog: { capture: jest.fn() } }));
jest.mock('@/lib/database/latest-schedule', () => ({
  latestSchedule: () => jest.requireActual<typeof import('@/lib/effects')>('@/lib/effects').attempting(mockLatestSchedule),
}));
jest.mock('@/utils/watchBridge', () => ({ hasWatchBridge: () => true }));

const first = sessionNumbered(1);
const second = sessionNumbered(2);
const outboxKey = getSavedSessionsOutboxKey(userId);
const listKey = getSavedSessionsKey(userId);
const offline = { syncOutbox: () => Effect.succeed(null) };
const refuse = () => { throw apiFailure(400); };
const storeList = (sessions: unknown) => AsyncStorage.setItem(listKey, JSON.stringify(sessions));

async function startedWith(...sessions: (typeof first)[]) {
  const phone = device();
  for (const session of sessions) await saveSession(phone, session);
  return phone;
}

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.mocked(posthog.capture).mockClear();
  await AsyncStorage.setItem(getOutboxSeededKey(userId), '1');
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  installServer();
});

afterEach(() => {
  setApiTransportForTests(null);
  jest.restoreAllMocks();
});

describe('a change to saved sessions', () => {
  it('asks for the list again only after the server refuses it', async () => {
    const phone = await startedWith(first);
    expect(phone.reloadWithoutPruning).not.toHaveBeenCalled();
    installServer({ beforeWrite: refuse });
    await expect(saveSession(phone, second)).resolves.toBe(false);
    expect(phone.reloadWithoutPruning).toHaveBeenCalledTimes(1);
    expect(phone.list()).toEqual([first]);
  });

  it('asks for the list again when the refusal it was told of is no longer in the queue', async () => {
    const phone = device();
    const syncOutbox = () => Effect.promise(async () => {
      const rev = (await readOutbox(userId)).sessions[first.id]?.rev ?? 0;
      await AsyncStorage.removeItem(outboxKey);
      return { authExpired: false, delivered: 0, remaining: 0, rejected: new Set([rev]), waitingForEdit: false };
    });
    await expect(saveSession({ ...phone, syncOutbox }, first)).resolves.toBe(false);
    expect(phone.reloadWithoutPruning).toHaveBeenCalledTimes(1);
    expect(phone.list()).toEqual([]);
  });

  it('keeps a session saved again, and not sent yet, while the server was refusing the first save of it', async () => {
    const phone = device();
    let again: Promise<boolean> | undefined;
    installServer({
      beforeWrite: async () => {
        if (again) throw new Error('offline');
        again = saveSession({ ...phone, ...offline }, first);
        await again;
        refuse();
      },
    });
    await expect(saveSession(phone, first)).resolves.toBe(false);
    await expect(again).resolves.toBe(true);
    expect(phone.list()).toEqual([first]);
  });

  it('is not an error, and is not counted, when the watch sends one older than the last edit', async () => {
    const phone = device();
    await recordSessionEdits(userId, [first.id], 300);
    await expect(saveSession(phone, first, { editedAtMs: 200 })).resolves.toBe(false);
    expect(posthog.capture).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it('is counted once unless it is silent', async () => {
    const phone = device();
    await saveSession(phone, first, { silent: true });
    expect(posthog.capture).not.toHaveBeenCalled();
    await saveSession(phone, second);
    expect(posthog.capture).toHaveBeenCalledTimes(1);
  });

  it('puts back a session whose removal is refused, and keeps what was read since an earlier save was sent', async () => {
    const phone = await startedWith(first, second);
    await saveSession({ ...phone, ...offline }, { ...second, notes: 'phone' });
    const tablet = { ...second, notes: 'tablet' };
    let sent = 0;
    installServer({
      beforeWrite: async () => {
        sent += 1;
        if (sent < 2) return;
        await promised(phone.commitSessions([tablet]));
        refuse();
      },
    });
    await expect(removeSession(phone, first.id)).resolves.toBe(false);
    expect(sent).toBe(2);
    expect(phone.list()).toEqual([tablet, first]);
  });

  it('sends the removal of a session that already has one waiting', async () => {
    const phone = await startedWith(first);
    await removeSession({ ...phone, ...offline }, first.id);
    expect((await readOutbox(userId)).sessions[first.id]).toMatchObject({ op: 'delete' });
    await expect(removeSession(phone, first.id)).resolves.toBe(true);
    expect(await fetchSavedSessions(token)).toEqual([]);
  });

  it('counts sessions saved together as saved when storage could not confirm the queue', async () => {
    const phone = device();
    const unavailable = new Error('storage unavailable');
    const write = jest.mocked(AsyncStorage.setItem);
    write.mockImplementationOnce(async () => {
      const read = jest.mocked(AsyncStorage.getItem);
      for (let i = 0; i < 3; i += 1) read.mockRejectedValueOnce(unavailable);
      throw unavailable;
    });
    await expect(phone.bulk(2)).resolves.toEqual({ total: 2, saved: 2 });
    expect(phone.list()).toHaveLength(2);
    expect(phone.unconfirmedEdits.has(userId)).toBe(true);
  });

  it('saves none of the athletes’ sessions when the schedule cannot be read', async () => {
    mockLatestSchedule.mockRejectedValueOnce(new Error('offline'));
    const phone = device();
    await expect(phone.bulk(2)).resolves.toEqual({ total: 0, saved: 0 });
    expect(phone.list()).toEqual([]);
  });
});

describe('sessions saved before the queue existed', () => {
  const settling = (getToken: () => Promise<string | null>) => {
    const phone = device({ getToken });
    return { phone, settle: () => promised(storedSessionsSettled(phone, userId)) };
  };

  it('are not read again once they are settled', async () => {
    const { phone, settle } = settling(async () => token);
    const readStoredSessions = jest.fn(phone.readStoredSessions);
    await expect(promised(storedSessionsSettled({ ...phone, readStoredSessions }, userId))).resolves.toBe(true);
    expect(readStoredSessions).not.toHaveBeenCalled();
    await expect(settle()).resolves.toBe(true);
  });

  it('are settled without a token when there are none', async () => {
    await AsyncStorage.removeItem(getOutboxSeededKey(userId));
    const getToken = jest.fn(async () => token);
    await expect(settling(getToken).settle()).resolves.toBe(true);
    expect(getToken).not.toHaveBeenCalled();
  });

  it('wait while the token is another account’s', async () => {
    await AsyncStorage.removeItem(getOutboxSeededKey(userId));
    await storeList([first]);
    await expect(settling(async () => tokenFor('someone-else')).settle()).resolves.toBe(false);
    expect((await readOutbox(userId)).sessions).toEqual({});
  });

  it('are noted by the first load, before sign-in is confirmed', async () => {
    await AsyncStorage.removeItem(getOutboxSeededKey(userId));
    await storeList([first]);
    await device({ verified: false }).load();
    expect(await AsyncStorage.getItem(getOutboxSeededKey(userId))).toBe(JSON.stringify([first.id]));
  });
});

describe('a load of saved sessions', () => {
  it('shows what is stored now, not what this screen read before', async () => {
    await storeList([first]);
    const phone = device({ verified: false });
    await phone.load();
    await storeList([second]);
    await phone.load();
    expect(phone.list()).toEqual([second]);
  });

  it('shows a session whose removal an older version queued but never stored', async () => {
    await storeList([first]);
    await AsyncStorage.setItem(outboxKey, JSON.stringify({
      nextRev: 6, sessions: { [first.id]: { op: 'delete', rev: 5, meet } }, resets: {},
    }));
    const phone = device({ verified: false });
    await phone.load();
    expect(phone.list()).toEqual([first]);
  });

  it('removes the stored list when the server has none', async () => {
    await storeList([first]);
    const phone = device();
    await phone.load();
    expect(phone.list()).toEqual([]);
    expect(await AsyncStorage.getItem(listKey)).toBeNull();
  });

  it.each([
    ['cannot be read', async () => { throw new Error('Clerk is offline'); }],
    ['is missing', async () => null],
    ['is another account’s', async () => tokenFor('someone-else')],
  ])('keeps the stored list and asks for nothing when the token %s', async (_case, getToken) => {
    await storeList([first]);
    const asked = jest.fn();
    installServer({ beforeList: asked });
    const phone = device({ getToken });
    await phone.load();
    expect(phone.list()).toEqual([first]);
    expect(asked).not.toHaveBeenCalled();
    expect(phone.setSyncFailed.mock.calls).toEqual([[true]]);
    expect(phone.setAuthExpired).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalledWith('Error loading saved sessions:', expect.anything());
    expect(phone.refreshPendingCount.mock.calls).toEqual([[true], []]);
    expect(phone.pruned).not.toHaveBeenCalled();
  });

  it('does not read the list after the server turned the token down for a save', async () => {
    await markSessionPut(userId, first);
    const asked = jest.fn();
    installServer({ beforeList: asked, beforeWrite: () => { throw apiFailure(401); } });
    const phone = device();
    await phone.load();
    expect(asked).not.toHaveBeenCalled();
    expect(phone.list()).toEqual([first]);
    expect(phone.setSyncFailed.mock.calls).toEqual([[true]]);
  });

  it('logs what the token claims when the server turns it down for the list', async () => {
    installServer({ beforeList: () => { throw apiFailure(401); } });
    const phone = device();
    await phone.load();
    expect(console.warn).toHaveBeenCalledWith(
      'Saved sessions: API rejected the sign-in token (401)', expect.objectContaining({ expiresInSeconds: null }),
    );
    expect(phone.setAuthExpired.mock.calls).toEqual([[true]]);
  });

  it('shows the stored list when a waiting edit still cannot be queued', async () => {
    await storeList([first]);
    const phone = device();
    phone.unconfirmedEdits.set(userId, sessionPutQueued(userId, { ...second, platform: '' }, { ids: [second.id], at: 1 }));
    await phone.load();
    expect(phone.list()).toEqual([first]);
    expect(phone.setSyncFailed.mock.calls).toEqual([[true]]);
  });

  it('shows no list while it cannot tell which changes are waiting', async () => {
    await storeList([first]);
    const read = jest.mocked(AsyncStorage.getItem);
    const original = read.getMockImplementation()!;
    read.mockImplementation(async (key) => {
      if (key === outboxKey) throw new Error('storage unavailable');
      return original(key);
    });
    const phone = device();
    try {
      await phone.load();
    } finally {
      read.mockImplementation(original);
    }
    expect(phone.store.publish).not.toHaveBeenCalled();
    expect(phone.setIsLoading.mock.calls).toEqual([[true], [false]]);
  });

  it('shows the list and reports the failure when a step of it breaks', async () => {
    await saveSession(device(), first);
    const bug = new TypeError('undefined is not a function');
    const phone = device({ pruneStartedSessions: Effect.sync(() => { throw bug; }) });
    await phone.load();
    expect(phone.list()).toEqual([expect.objectContaining({ id: first.id })]);
    expect(console.error).toHaveBeenCalledWith('Error loading saved sessions:', bug);
    expect(phone.setSyncFailed).toHaveBeenLastCalledWith(true);
    expect(phone.setIsLoading.mock.calls).toEqual([[true], [false]]);
  });

  it('reads the list again when a save is refused while recovered sessions are sent', async () => {
    await storeList([first]);
    await AsyncStorage.setItem(outboxKey, '{"sessions":{');
    let sent = 0;
    const listRead = jest.fn();
    installServer({
      afterList: listRead,
      beforeWrite: async () => {
        sent += 1;
        if (sent === 1) await markSessionPut(userId, second);
        else refuse();
      },
    });
    const phone = device();
    await phone.load();
    expect(listRead).toHaveBeenCalledTimes(2);
    expect(phone.list()).toEqual([expect.objectContaining({ id: first.id })]);
  });

  it('reads another phone’s save from the server', async () => {
    const call = installServer();
    await call(putSavedSession, {
      sessionId: first.id, device: 'tablet-id', rev: 1, meet, session_number: 1, platform: 'Red', notes: 'tablet',
    });
    const phone = device();
    await phone.load();
    expect(phone.list()).toEqual([expect.objectContaining({ id: first.id, notes: 'tablet' })]);
    expect(phone.pruned).toHaveBeenCalledTimes(1);
  });
});
