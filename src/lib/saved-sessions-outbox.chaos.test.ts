import AsyncStorage from '@react-native-async-storage/async-storage';
import * as fc from 'fast-check';

import { MeetCalApiError, MeetCalApiTimeoutError } from '@/lib/api/meetcal-api';
import { TransportRequestError } from '@/lib/api/transport';
import { classifySyncError } from '@/lib/saved-sessions-outbox';
import { hostileValueArb } from '@/test-support/arbitraries';
import { HTTP_FAULT_STATUSES, installChaosTransport, installStorageChaos, type TransportFault } from '@/test-support/chaos';
import {
  converge,
  LATE_LANDING_MS,
  OWNER,
  OWNER_TOKEN,
  outboxCommandArbs,
  serverTransport,
  sessionBody,
  settle,
  startRun,
  wireOf,
  type AnswerFault,
  type Harness,
} from '@/test-support/saved-sessions-outbox-model';

jest.mock('expo-crypto', () => ({ randomUUID: jest.fn() }));

const MAX_COMMANDS = 30;
const NUM_RUNS = Number(process.env.FC_NUM_RUNS) || 100;
const MODEL_TIMEOUT_MS = Math.max(180_000, NUM_RUNS * 500);
const REPLAY_PATH = process.env.FC_REPLAY_PATH || undefined;

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('saved-sessions outbox under chaos (model-based)', () => {
  it(
    'never loses or resurrects a write, and converges on the user\'s last intent',
    async () => {
      await fc.assert(
        fc.asyncProperty(fc.commands(outboxCommandArbs, { maxCommands: MAX_COMMANDS, size: 'max', replayPath: REPLAY_PATH }), async (commands) => {
          const { m, h, dispose } = await startRun();
          try {
            await fc.asyncModelRun(() => ({ model: m, real: h }), commands);
            await converge(m, h);
          } finally {
            dispose();
          }
        }),
      );
    },
    MODEL_TIMEOUT_MS,
  );
});

describe('outbox defects the model found', () => {
  const ID = 'Spring Open-1-Red';
  // oxlint-disable-next-line meetcal-tests/shared-waiting -- flushes the outbox under test, it does not wait for effects
  const flush = (h: Harness) => settle(h.outbox.flushOutbox(OWNER, async () => OWNER_TOKEN), 'flush');

  async function withDevice(run: (h: Harness) => Promise<void>): Promise<void> {
    const { h, dispose } = await startRun();
    try {
      await run(h);
    } finally {
      dispose();
    }
  }

  it('keeps a save made after a delivered reset whose clear was lost', () =>
    withDevice(async (h) => {
      const chaos = installChaosTransport(serverTransport(h, []), []);
      try {
        await h.outbox.markResetPending(OWNER, 'Spring Open');
        await h.outbox.markSessionPut(OWNER, sessionBody(ID, 1));
        const storage = installStorageChaos([{ kind: 'pass' }, { kind: 'pass' }, { kind: 'lose-write' }]);
        try {
          await flush(h);
        } finally {
          storage.restore();
        }
        await flush(h);
        expect(h.server.wires(OWNER).get(ID)).toBe(wireOf(h.outbox, sessionBody(ID, 1)));
      } finally {
        chaos.restore();
      }
    }),
  );

  it('refuses a save with a body the outbox cannot read back, keeping the unsave it would replace', () =>
    withDevice(async (h) => {
      const chaos = installChaosTransport(serverTransport(h, []), []);
      try {
        await h.outbox.markSessionPut(OWNER, sessionBody(ID, 1));
        await flush(h);
        await h.outbox.markSessionDelete(OWNER, ID, 'Spring Open');
        await expect(h.outbox.markSessionPut(OWNER, sessionBody(ID, 7, true))).rejects.toThrow('unreadable session body');
        await flush(h);
        expect(h.server.wires(OWNER).has(ID)).toBe(false);
      } finally {
        chaos.restore();
      }
    }),
  );

  it('keeps a session unsaved when a save that timed out lands after the unsave', () =>
    withDevice(async (h) => {
      await h.outbox.markSessionPut(OWNER, sessionBody(ID, 1));
      const late = installChaosTransport(serverTransport(h, [{ kind: 'late', delayMs: LATE_LANDING_MS }]), []);
      try {
        await flush(h);
      } finally {
        late.restore();
      }
      await h.outbox.markSessionDelete(OWNER, ID, 'Spring Open');
      const healthy = installChaosTransport(serverTransport(h, []), []);
      try {
        await flush(h);
        expect(h.outbox.countPendingWrites(await h.outbox.readOutbox(OWNER))).toBe(0);
        await jest.advanceTimersByTimeAsync(LATE_LANDING_MS);
        expect(h.server.wires(OWNER).has(ID)).toBe(false);
      } finally {
        healthy.restore();
      }
    }),
  );

  const refusedAfterLostAnswer: { issue: string; faults: TransportFault[]; answers: AnswerFault[] }[] = [
    { issue: '#503', faults: [{ kind: 'pass' }, { kind: 'status', status: 404 }], answers: [{ kind: 'lost', how: 'bad-gateway' }] },
    { issue: '#517', faults: [{ kind: 'truncate' }, { kind: 'status', status: 408 }], answers: [] },
  ];
  it.each(refusedAfterLostAnswer)(
    'fetches the list again when a write that landed unanswered is refused on resend ($issue)',
    ({ faults, answers }) =>
      withDevice(async (h) => {
        const id = 'Fall Classic-1-Red';
        const saved = wireOf(h.outbox, sessionBody(id, 4));
        await h.outbox.markSessionPut(OWNER, sessionBody(id, 4));
        const marker = h.outbox.currentDeliverySeq();
        const stale = h.server.sessions(OWNER);
        const chaos = installChaosTransport(serverTransport(h, answers), faults);
        try {
          await flush(h);
          expect(h.outbox.countPendingWrites(await h.outbox.readOutbox(OWNER))).toBe(1);
          await flush(h);
        } finally {
          chaos.restore();
        }
        const outbox = await h.outbox.readOutbox(OWNER);
        expect(h.outbox.countPendingWrites(outbox)).toBe(0);
        expect(h.server.wires(OWNER).get(id)).toBe(saved);
        expect(h.outbox.mergeServerSessions(stale, outbox, h.outbox.deliveriesSince(OWNER, marker))).toEqual([]);
        expect(h.outbox.mustRefetchSince(OWNER, marker)).toBe(true);
        const refetch = h.outbox.currentDeliverySeq();
        expect(h.outbox.mustRefetchSince(OWNER, refetch)).toBe(false);
        const merged = h.outbox.mergeServerSessions(h.server.sessions(OWNER), outbox, h.outbox.deliveriesSince(OWNER, refetch));
        expect(merged.map((session) => wireOf(h.outbox, session))).toEqual([saved]);
      }),
  );

  const refusedReplacements: { change: string; replace: (h: Harness, id: string) => Promise<unknown> }[] = [
    { change: 'an edit', replace: (h, id) => h.outbox.markSessionPut(OWNER, sessionBody(id, 2)) },
    { change: 'a meet reset', replace: (h) => h.outbox.markResetPending(OWNER, 'Fall Classic') },
  ];
  it.each(refusedReplacements)(
    'fetches the list again when $change that replaced a save that landed unanswered is refused',
    ({ replace }) =>
      withDevice(async (h) => {
        const id = 'Fall Classic-1-Red';
        const landed = wireOf(h.outbox, sessionBody(id, 1));
        await h.outbox.markSessionPut(OWNER, sessionBody(id, 1));
        const marker = h.outbox.currentDeliverySeq();
        const stale = h.server.sessions(OWNER);
        const lost = installChaosTransport(serverTransport(h, [{ kind: 'lost', how: 'network' }]), []);
        try {
          await flush(h);
        } finally {
          lost.restore();
        }
        await replace(h, id);
        const refused = installChaosTransport(serverTransport(h, []), [{ kind: 'status', status: 400 }]);
        try {
          await flush(h);
        } finally {
          refused.restore();
        }
        const outbox = await h.outbox.readOutbox(OWNER);
        expect(h.outbox.countPendingWrites(outbox)).toBe(0);
        expect(h.server.wires(OWNER).get(id)).toBe(landed);
        expect(h.outbox.mergeServerSessions(stale, outbox, h.outbox.deliveriesSince(OWNER, marker))).toEqual([]);
        expect(h.outbox.mustRefetchSince(OWNER, marker)).toBe(true);
        const refetch = h.outbox.currentDeliverySeq();
        const merged = h.outbox.mergeServerSessions(h.server.sessions(OWNER), outbox, h.outbox.deliveriesSince(OWNER, refetch));
        expect(merged.map((session) => wireOf(h.outbox, session))).toEqual([landed]);
      }),
  );

  const clearedWithoutMerging: { answer: string; replace: (h: Harness) => Promise<unknown>; faults: TransportFault[] }[] = [
    { answer: 'refused', replace: (h) => h.outbox.markResetPending(OWNER, 'Spring Open'), faults: [{ kind: 'status', status: 400 }] },
    { answer: 'superseded', replace: async () => undefined, faults: [] },
  ];
  it.each(clearedWithoutMerging)(
    'fetches the list again when a fetch or its merge overlaps a $answer write leaving the outbox',
    ({ replace, faults }) =>
      withDevice(async (h) => {
        const marker = h.outbox.currentDeliverySeq();
        await h.outbox.markSessionPut(OWNER, sessionBody(ID, 1));
        const lost = installChaosTransport(serverTransport(h, [{ kind: 'lost', how: 'network' }]), []);
        try {
          await flush(h);
        } finally {
          lost.restore();
        }
        await replace(h);

        const setItem = jest.mocked(AsyncStorage.setItem);
        const store = setItem.getMockImplementation()!;
        const refetchesOnceCleared: boolean[] = [];
        let fetchStartedBeforeClear = marker;
        setItem.mockImplementation(async (...entry) => {
          fetchStartedBeforeClear = h.outbox.currentDeliverySeq();
          await store(...entry);
          const pending = h.outbox.countPendingWrites(await h.outbox.readOutbox(OWNER));
          if (pending === 0) refetchesOnceCleared.push(h.outbox.mustRefetchSince(OWNER, marker));
        });
        const answered = installChaosTransport(serverTransport(h, []), faults);
        try {
          await flush(h);
        } finally {
          answered.restore();
          setItem.mockImplementation(store);
        }
        expect(refetchesOnceCleared).toEqual([true]);
        expect(fetchStartedBeforeClear).toBeGreaterThan(marker);
        expect(h.outbox.mustRefetchSince(OWNER, fetchStartedBeforeClear)).toBe(true);
      }),
  );

  it('fetches the list again when a fetch overlaps a superseded write whose clear is reported as failed', () =>
    withDevice(async (h) => {
      await h.outbox.markSessionPut(OWNER, sessionBody(ID, 1));
      const lost = installChaosTransport(serverTransport(h, [{ kind: 'lost', how: 'network' }]), []);
      try {
        await flush(h);
      } finally {
        lost.restore();
      }
      const before = h.outbox.currentDeliverySeq();
      const setItem = jest.mocked(AsyncStorage.setItem);
      const store = setItem.getMockImplementation()!;
      let fetchStartedBeforeClear = before;
      setItem.mockImplementation(async () => {
        fetchStartedBeforeClear = h.outbox.currentDeliverySeq();
        throw new Error('disk full');
      });
      const healthy = installChaosTransport(serverTransport(h, []), []);
      try {
        await flush(h);
      } finally {
        healthy.restore();
        setItem.mockImplementation(store);
      }
      expect(fetchStartedBeforeClear).toBeGreaterThan(before);
      expect(h.outbox.mustRefetchSince(OWNER, fetchStartedBeforeClear)).toBe(true);
    }),
  );

  it('keeps a meet reset when a save from before it lands after it', () =>
    withDevice(async (h) => {
      await h.outbox.markSessionPut(OWNER, sessionBody(ID, 1));
      const late = installChaosTransport(serverTransport(h, [{ kind: 'late', delayMs: LATE_LANDING_MS }]), []);
      try {
        await flush(h);
      } finally {
        late.restore();
      }
      await h.outbox.markResetPending(OWNER, 'Spring Open');
      const healthy = installChaosTransport(serverTransport(h, []), []);
      try {
        await flush(h);
        await jest.advanceTimersByTimeAsync(LATE_LANDING_MS);
        expect(h.server.wires(OWNER).has(ID)).toBe(false);
      } finally {
        healthy.restore();
      }
    }),
  );

  it('keeps a session saved after a meet reset that lands late', () =>
    withDevice(async (h) => {
      await h.outbox.markResetPending(OWNER, 'Spring Open');
      const late = installChaosTransport(serverTransport(h, [{ kind: 'late', delayMs: 30_000 }]), []);
      try {
        await flush(h);
      } finally {
        late.restore();
      }
      await h.outbox.markSessionPut(OWNER, sessionBody(ID, 2));
      const healthy = installChaosTransport(serverTransport(h, []), []);
      try {
        await flush(h);
        expect(h.outbox.countPendingWrites(await h.outbox.readOutbox(OWNER))).toBe(0);
        await jest.advanceTimersByTimeAsync(30_000);
        expect(h.server.wires(OWNER).get(ID)).toBe(wireOf(h.outbox, sessionBody(ID, 2)));
      } finally {
        healthy.restore();
      }
    }),
  );
});

describe('classifySyncError', () => {
  type Case = { error: unknown; expected: 'auth' | 'rejected' | 'retry' };

  function documented(status: number): 'auth' | 'rejected' | 'retry' {
    if (status === 401) return 'auth';
    if (status === 429) return 'retry';
    if (Number.isInteger(status) && status >= 400 && status <= 499) return 'rejected';
    return 'retry';
  }

  const statusArb = fc.oneof(
    fc.constantFrom(...HTTP_FAULT_STATUSES),
    fc.integer({ min: 100, max: 599 }),
    fc.integer({ min: -1_000, max: 10_000 }),
  );

  const caseArb: fc.Arbitrary<Case> = fc.oneof(
    statusArb.map((status): Case => ({ error: new MeetCalApiError('refused', status, ''), expected: documented(status) })),
    fc.constant<Case>({ error: new MeetCalApiTimeoutError('POST', '/users/me/saved-sessions/x', 10_000), expected: 'retry' }),
    fc.constant<Case>({ error: new TypeError('Network request failed'), expected: 'retry' }),
    fc.constant<Case>({ error: new Error('Your request could not be processed. Please try again later.'), expected: 'retry' }),
    statusArb.map((status): Case => ({ error: new TransportRequestError('raw', status, ''), expected: 'retry' })),
    statusArb.map((status): Case => ({ error: { name: 'MeetCalApiError', status }, expected: 'retry' })),
    hostileValueArb.map((error): Case => ({ error, expected: 'retry' })),
  );

  it('sorts every failure into auth, rejected or retry by the documented rules', () => {
    fc.assert(
      fc.property(caseArb, ({ error, expected }) => {
        expect(classifySyncError(error)).toBe(expected);
      }),
    );
  });
});
