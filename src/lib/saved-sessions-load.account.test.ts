import AsyncStorage from '@react-native-async-storage/async-storage';

import { setApiTransportForTests } from '@/lib/api/transport';
import { promised } from '@/lib/effects';
import { storedSessionsSettled } from '@/lib/saved-sessions-load';
import { getOutboxSeededKey, getSavedSessionsOutboxKey, sessionPutQueued } from '@/lib/saved-sessions-outbox';
import { parseOutbox } from '@/lib/saved-sessions-outbox-format';
import { markSessionPut, readOutbox } from '@/test-support/promised-outbox';
import { removeSession, resetAllSessions, saveSession } from '@/test-support/promised-saved-sessions';
import { apiFailure } from '@/test-support/recording-transport';
import { device, installServer, meet, sessionNumbered, token, userId } from '@/test-support/saved-sessions-phone';
import { getSavedSessionsKey } from '@/utils/session';

jest.mock('@/lib/posthog', () => ({ posthog: { capture: jest.fn() } }));
jest.mock('@/lib/database/latest-schedule', () => ({
  latestSchedule: () => jest.requireActual<typeof import('effect/Effect')>('effect/Effect').succeed({ schedule: [] }),
}));
jest.mock('@/utils/watchBridge', () => ({ hasWatchBridge: () => true }));

type Phone = ReturnType<typeof device>;

interface Scenario {
  prepare?: (phone: Phone) => Promise<unknown>;
  run: (phone: Phone) => Promise<unknown>;
  refuses?: boolean;
  listFails?: boolean;
  serverStartsEmpty?: boolean;
  isFirstLaunch?: boolean;
  listCannotBeStored?: boolean;
  mayStillQueueAt?: number[];
}

const load = (phone: Phone) => phone.load();
const queuedOffline = () => markSessionPut(userId, sessionNumbered(5));
const unconfirmedSave = async (phone: Phone) => {
  phone.unconfirmedEdits.set(userId, sessionPutQueued(userId, sessionNumbered(7), { ids: [sessionNumbered(7).id], at: Date.now() }));
};
const settleOlderSessions = (phone: Phone) => {
  const getToken = async () => {
    const ownToken = await phone.getToken();
    return phone.isActive(userId) ? ownToken : null;
  };
  return promised(storedSessionsSettled({ ...phone, getToken }, userId));
};
const writes: Record<string, (phone: Phone) => Promise<unknown>> = {
  save: (phone) => saveSession(phone, sessionNumbered(3)),
  'save from the watch': (phone) => saveSession(phone, sessionNumbered(3), { editedAtMs: Date.now() }),
  'save of athletes': (phone) => phone.bulk(2, 3),
  removal: (phone) => removeSession(phone, sessionNumbered(1).id),
  'removal from the watch': (phone) => removeSession(phone, sessionNumbered(1).id, { editedAtMs: Date.now() }),
  reset: (phone) => resetAllSessions(phone, meet),
};
const scenarios: [string, Scenario][] = [
  ...Object.entries(writes).flatMap(([name, run]): [string, Scenario][] => [
    [name, { run }],
    [`refused ${name}`, { run, refuses: true }],
    [`${name} whose list cannot be stored`, { run, listCannotBeStored: true }],
  ]),
  ['load', { run: load }],
  ['load that sends an earlier save', { prepare: queuedOffline, run: load }],
  ['load that finds no sessions', { run: load, serverStartsEmpty: true }],
  ['load whose list cannot be read', { run: load, listFails: true }],
  ['load that makes an unconfirmed save again', { prepare: unconfirmedSave, run: load, mayStillQueueAt: [2] }],
  ['first load of an older version’s sessions', { run: load, isFirstLaunch: true, serverStartsEmpty: true }],
  ['takeover of an older version’s sessions', { run: settleOlderSessions, isFirstLaunch: true, serverStartsEmpty: true, mayStillQueueAt: [14] }],
];

async function startedPhone(scenario: Scenario, onStep: (kind?: string) => void) {
  await AsyncStorage.clear();
  let isPrepared = false;
  const step = (kind?: string) => { if (isPrepared) onStep(kind); };
  installServer({
    beforeList: () => {
      step('list asked');
      if (isPrepared && scenario.listFails) throw new Error('offline');
    },
    afterList: () => step(),
    beforeWrite: () => { if (isPrepared && scenario.refuses) throw apiFailure(400); },
    afterWrite: () => step(),
  });
  const getToken = async () => {
    step();
    return token;
  };
  const phone = device({ getToken }, () => step());
  if (!scenario.serverStartsEmpty) {
    await saveSession(phone, sessionNumbered(1));
    await saveSession(phone, sessionNumbered(2));
  }
  await AsyncStorage.setItem(getSavedSessionsKey(userId), JSON.stringify([sessionNumbered(1), sessionNumbered(2)]));
  if (!scenario.isFirstLaunch) await AsyncStorage.setItem(getOutboxSeededKey(userId), '1');
  await scenario.prepare?.(phone);
  phone.outsideQueue.length = 0;
  isPrepared = true;
  return { phone, step };
}

const storageCalls = ['getItem', 'setItem', 'removeItem'] as const;

function watchStorage(started: (call: (typeof storageCalls)[number], key: string) => (answer: unknown) => void) {
  const restores = storageCalls.map((name) => {
    const mock = jest.mocked(AsyncStorage[name]);
    const original = mock.getMockImplementation() as (...asked: unknown[]) => Promise<never>;
    mock.mockImplementation(async (...asked: unknown[]) => {
      const finished = started(name, String(asked[0]));
      const answer = await original(...asked);
      finished(answer);
      return answer;
    });
    return () => mock.mockImplementation(original);
  });
  return () => { for (const restore of restores) restore(); };
}

const nextRevIn = (queue: unknown) => parseOutbox(typeof queue === 'string' ? queue : null).nextRev;

async function runLeavingAt(scenario: Scenario, leaveAt: number) {
  let steps = 0;
  let hasLeft = false;
  const lateCalls: string[] = [];
  let leave = () => {};
  const onStep = (kind?: string) => {
    if (hasLeft && kind) lateCalls.push(kind);
    steps += 1;
    if (steps === leaveAt) {
      hasLeft = true;
      leave();
    }
  };
  const { phone, step } = await startedPhone(scenario, onStep);
  leave = phone.signOut;
  let revAfterLeaving: number | undefined;
  const restore = watchStorage((call, key) => {
    const isLate = hasLeft;
    const storesList = call !== 'getItem' && key === getSavedSessionsKey(userId);
    if (isLate && storesList) lateCalls.push(`${call} list`);
    if (scenario.listCannotBeStored && storesList) throw new Error('disk full');
    return (answer) => {
      if (isLate && key === getSavedSessionsOutboxKey(userId) && call === 'getItem') revAfterLeaving ??= nextRevIn(answer);
      step();
    };
  });
  try {
    await scenario.run(phone);
  } finally {
    restore();
  }
  const { nextRev } = await readOutbox(userId);
  return { phone, steps, lateCalls, queuedAfterLeaving: !scenario.mayStillQueueAt?.includes(leaveAt) && revAfterLeaving !== undefined && revAfterLeaving !== nextRev };
}

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  setApiTransportForTests(null);
  jest.restoreAllMocks();
});

describe.each(scenarios)('a %s', (_name, scenario) => {
  it('reads and stores the list only in its turn in the queue', async () => {
    const { phone } = await runLeavingAt(scenario, 0);
    expect(phone.outsideQueue).toEqual([]);
  });

  it('shows, stores, queues and asks for nothing more once the account has left, whenever that is', async () => {
    const { steps } = await runLeavingAt(scenario, 0);
    expect(steps).toBeGreaterThan(5);
    for (let leaveAt = 1; leaveAt <= steps; leaveAt += 1) {
      const { phone, lateCalls, queuedAfterLeaving } = await runLeavingAt(scenario, leaveAt);
      expect({ leaveAt, shown: phone.afterSignOut, lateCalls, queuedAfterLeaving })
        .toEqual({ leaveAt, shown: [], lateCalls: [], queuedAfterLeaving: false });
    }
  });
});
