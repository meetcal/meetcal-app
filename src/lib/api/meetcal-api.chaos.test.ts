import * as fc from 'fast-check';

import { clearHttpValidatorCache } from '@/lib/api/revalidated-reads';
import { deleteSavedSession, fetchSavedSessions } from '@/lib/api/saved-sessions-api';
import { fetchApiAthletes, fetchApiMeetByName, fetchApiMeets } from '@/lib/api/meets-api';
import { fetchApiClubMeets } from '@/lib/api/clubs-api';
import { MEET_PACKAGE_TIMEOUT_MS } from '@/lib/api/meet-package-api';
import { fetchApiWsoRecordsTagged, type ApiWsoRecordRow } from '@/lib/api/reference-api';
import { fetchApiYearBestsByNames } from '@/lib/api/results-api';
import { MeetCalApiError, MeetCalApiTimeoutError } from '@/lib/api/meetcal-api';
import { resetServerClockForTests } from '@/lib/api/server-clock';
import type { TransportFault } from './chaos-transport';
import { isClockCall, jsonTransportStub } from '@/test-support/json-transport-stub';
import { CONVEX_TRANSIENT_MESSAGE, setApiTransportForTests, type ApiCall, type Transport } from './transport';
import { REQUEST_INACTIVITY_TIMEOUT_MS } from './network-policy';
import { hostileStringArb } from '@/test-support/arbitraries';
import {
  faultPlanArb,
  installChaosTransport,
  settlingTransportFaultArb,
  type ChaosTransport,
} from '@/test-support/chaos';
import { itemAt } from '@/test-support/checked-access';
import { subscribeTestUser } from '@/test-support/subscriber';
import { freshAnswer } from '@/test-support/fresh-answer';
import { fetchApiMeetPackageConditional } from '@/test-support/promised';

beforeEach(subscribeTestUser);


const MEET_ROW = {
  name: 'Meet',
  start_date: '2026-06-20',
  end_date: '2026-06-21',
  time_zone: 'America/Chicago',
  status: 'upcoming',
  venue_name: 'Hall',
  venue_street: '1 Main',
  venue_city: 'City',
  venue_state: 'ST',
  venue_zip: '00000',
};

const ATHLETE_ROW = {
  member_id: '1',
  name: 'Athlete A',
  age: 30,
  club: 'Club',
  wso: null,
  gender: 'Male',
  weight_class: '89',
  entry_total: 250,
  adaptive: false,
  session_number: 1,
  session_platform: 'Red',
};

const PACKAGE = { meet: MEET_ROW, schedule: [], athletes: [ATHLETE_ROW], meet_results: [] };

const healthy: Transport = jsonTransportStub((path) => {
  switch (path) {
    case '/meets':
      return [MEET_ROW];
    case '/meets/details':
      return MEET_ROW;
    case '/meets/athletes':
      return [ATHLETE_ROW];
    case '/meets/package':
      return PACKAGE;
    case '/lifting-results/bests':
      return [{ name: 'Athlete A', best_snatch: 100, best_cj: 120, best_total: 220 }];
    case '/clubs/meets':
      return { meets: [{ meet: 'Test Meet', date: '2026-03-27', status: 'completed', has_results: true }], truncated: false };
    case '/users/me/saved-sessions':
      return { sessions: [] };
    case '/users/me/saved-sessions/s1':
      return { deleted: true };
    default:
      throw new Error(`unexpected call to ${path}`);
  }
});

type Fetcher = {
  name: string;
  run: () => Promise<unknown>;
  timeoutMs: number;
  valid: (value: unknown) => boolean;
  notFoundIsNull?: boolean;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isArrayOf = (value: unknown, row: (item: unknown) => boolean) => Array.isArray(value) && value.every(row);
const isMeet = (value: unknown) => isObject(value) && typeof value.name === 'string' && isObject(value.time);

const FETCHERS: Fetcher[] = [
  { name: 'fetchApiMeets', run: () => fetchApiMeets(), timeoutMs: REQUEST_INACTIVITY_TIMEOUT_MS, valid: (v) => isArrayOf(v, isMeet) },
  {
    name: 'fetchApiMeetByName',
    run: () => fetchApiMeetByName('Meet'),
    timeoutMs: REQUEST_INACTIVITY_TIMEOUT_MS,
    valid: (v) => v === null || isMeet(v),
    notFoundIsNull: true,
  },
  {
    name: 'fetchApiAthletes',
    run: () => fetchApiAthletes('Meet'),
    timeoutMs: REQUEST_INACTIVITY_TIMEOUT_MS,
    valid: (v) => isArrayOf(v, (row) => isObject(row) && typeof row.name === 'string'),
  },
  {
    name: 'fetchApiMeetPackageConditional',
    run: () => fetchApiMeetPackageConditional('Meet'),
    timeoutMs: MEET_PACKAGE_TIMEOUT_MS,
    valid: (v) => isObject(v) && v.status === 'fresh' && isObject(v.package),
  },
  {
    name: 'fetchApiYearBestsByNames',
    run: () => fetchApiYearBestsByNames(['Athlete A']),
    timeoutMs: REQUEST_INACTIVITY_TIMEOUT_MS,
    valid: (v) =>
      isObject(v) &&
      Object.values(v).every((bests) => isObject(bests) && Object.values(bests).every(Number.isFinite)),
  },
  {
    name: 'fetchApiClubMeets',
    run: () => fetchApiClubMeets('Club'),
    timeoutMs: REQUEST_INACTIVITY_TIMEOUT_MS,
    valid: (v) => isArrayOf(v, (row) => isObject(row) && typeof row.meet === 'string' && row.meet.length > 0),
  },
  {
    name: 'fetchSavedSessions',
    run: () => fetchSavedSessions('token'),
    timeoutMs: REQUEST_INACTIVITY_TIMEOUT_MS,
    valid: (v) => isArrayOf(v, (row) => isObject(row) && typeof row.session_id === 'string'),
  },
  {
    name: 'deleteSavedSession',
    run: () => deleteSavedSession('token', 's1'),
    timeoutMs: REQUEST_INACTIVITY_TIMEOUT_MS,
    valid: (v) => isObject(v) && typeof v.deleted === 'boolean',
  },
];

const fetcherArb = fc.constantFrom(...FETCHERS);

type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };

function outcomeOf(promise: Promise<unknown>): Promise<Outcome> {
  return promise.then(
    (value): Outcome => ({ ok: true, value }),
    (error: unknown): Outcome => ({ ok: false, error }),
  );
}

function dataCalls(chaos: ChaosTransport) {
  return chaos.calls.filter(({ call }) => !isClockCall(call));
}

function expectPlainError(outcome: Outcome) {
  expect(outcome.ok).toBe(false);
  if (outcome.ok) return;
  expect(outcome.error).toBeInstanceOf(Error);
  expect(outcome.error).not.toBeInstanceOf(MeetCalApiError);
  expect(outcome.error).not.toBeInstanceOf(MeetCalApiTimeoutError);
}

function expectClassified(fetcher: Fetcher, fault: TransportFault, outcome: Outcome) {
  switch (fault.kind) {
    case 'pass':
      expect(outcome.ok && fetcher.valid(outcome.value)).toBe(true);
      return;
    case 'network':
      expectPlainError(outcome);
      expect(outcome.ok ? null : outcome.error).toBeInstanceOf(TypeError);
      return;
    case 'status':
      if (fetcher.notFoundIsNull && fault.status === 404) {
        expect(outcome).toEqual({ ok: true, value: null });
        return;
      }
      expect(outcome.ok ? null : outcome.error).toBeInstanceOf(MeetCalApiError);
      expect((outcome as { error: MeetCalApiError }).error.status).toBe(fault.status);
      return;
    case 'transient':
      expectPlainError(outcome);
      expect((outcome as { error: Error }).error.message).toMatch(CONVEX_TRANSIENT_MESSAGE);
      return;
    case 'garbage':
      if (outcome.ok) expect(fetcher.valid(outcome.value)).toBe(true);
      else expectPlainError(outcome);
      return;
    case 'truncate':
      expectPlainError(outcome);
      return;
    case 'delay':
    case 'hang':
      throw new Error(`unexpected fault ${fault.kind}`);
  }
}

let chaos: ChaosTransport | null = null;

function install(inner: Transport, plan: readonly TransportFault[]): ChaosTransport {
  chaos?.restore();
  chaos = installChaosTransport(inner, plan);
  return chaos;
}

beforeEach(() => {
  resetServerClockForTests();
  clearHttpValidatorCache();
  jest.spyOn(console, 'info').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  chaos?.restore();
  chaos = null;
  setApiTransportForTests(null);
  resetServerClockForTests();
  clearHttpValidatorCache();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('request() under settling transport faults (chaos)', () => {
  it('ends every call in the outcome its deciding fault calls for', async () => {
    await fc.assert(
      fc.asyncProperty(fetcherArb, faultPlanArb(settlingTransportFaultArb, 3), async (fetcher, plan) => {
        clearHttpValidatorCache();
        const run = install(healthy, plan);
        const outcome = await outcomeOf(fetcher.run());
        const calls = dataCalls(run);
        expect(calls.length).toBeGreaterThanOrEqual(1);
        expect(calls.length).toBeLessThanOrEqual(2);
        expectClassified(fetcher, itemAt(calls, -1).fault, outcome);
      }),
    );
  });

  it('recovers on the next healthy call after any fault', async () => {
    await fc.assert(
      fc.asyncProperty(fetcherArb, settlingTransportFaultArb, async (fetcher, fault) => {
        clearHttpValidatorCache();
        install(healthy, [fault]);
        await outcomeOf(fetcher.run());
        const next = await outcomeOf(fetcher.run());
        expect(next.ok && fetcher.valid(next.value)).toBe(true);
      }),
    );
  });
});

describe('request() timeouts under hanging and slow transports (chaos)', () => {
  it('times a hung call out at its limit and aborts it', async () => {
    await fc.assert(
      fc.asyncProperty(fetcherArb, async (fetcher) => {
        jest.useFakeTimers();
        resetServerClockForTests();
        clearHttpValidatorCache();
        const run = install(healthy, [{ kind: 'hang' }]);
        let settled = false;
        const pending = outcomeOf(fetcher.run()).finally(() => {
          settled = true;
        });

        await jest.advanceTimersByTimeAsync(fetcher.timeoutMs - 1);
        expect(settled).toBe(false);
        const hung = itemAt(dataCalls(run), 0);
        expect(hung.call.signal?.aborted).toBe(false);

        await jest.advanceTimersByTimeAsync(1);
        const outcome = await pending;
        expect(outcome.ok ? null : outcome.error).toBeInstanceOf(MeetCalApiTimeoutError);
        expect((outcome as { error: MeetCalApiTimeoutError }).error.timeoutMs).toBe(fetcher.timeoutMs);
        expect(hung.call.signal?.aborted).toBe(true);
        expect(jest.getTimerCount()).toBe(0);
        jest.useRealTimers();
      }),
    );
  });

  it('answers a slow call inside its limit and times it out from the limit on', async () => {
    await fc.assert(
      fc.asyncProperty(
        fetcherArb,
        fc.oneof(fc.integer({ min: 0, max: 20_000 }), fc.constantFrom(REQUEST_INACTIVITY_TIMEOUT_MS - 1, REQUEST_INACTIVITY_TIMEOUT_MS, MEET_PACKAGE_TIMEOUT_MS)),
        async (fetcher, ms) => {
          jest.useFakeTimers();
          resetServerClockForTests();
          clearHttpValidatorCache();
          const run = install(healthy, [{ kind: 'delay', ms }]);
          const pending = outcomeOf(fetcher.run());
          await jest.advanceTimersByTimeAsync(Math.max(ms, fetcher.timeoutMs));
          const outcome = await pending;
          if (ms >= fetcher.timeoutMs) {
            expect(outcome.ok ? null : outcome.error).toBeInstanceOf(MeetCalApiTimeoutError);
            expect(itemAt(dataCalls(run), 0).call.signal?.aborted).toBe(true);
          } else {
            expect(outcome.ok && fetcher.valid(outcome.value)).toBe(true);
          }
          expect(jest.getTimerCount()).toBe(0);
          jest.useRealTimers();
        },
      ),
    );
  });
});

type WsoKey = { wso: string; ageCategory?: string; gender?: string };

function keyId(args: Record<string, unknown>): string {
  return JSON.stringify([args.wso, args.ageCategory ?? null, args.gender ?? null]);
}

function rowsFor(id: string, version: number): ApiWsoRecordRow[] {
  return [
    {
      wso: id,
      age_category: null,
      gender: null,
      weight_class: null,
      snatch_record: null,
      cj_record: null,
      total_record: version,
    },
  ];
}

function createServer() {
  const versions = new Map<string, number>();
  const version = (id: string) => versions.get(id) ?? 0;
  const answer = (call: ApiCall): unknown => {
    if (isClockCall(call)) return Date.now();
    if (call.fn !== 'reference:wsoRecords') throw new Error(`unexpected call to ${call.fn}`);
    const id = keyId(call.args);
    const etag = `"${id}@${version(id)}"`;
    if (call.args.ifNoneMatch === etag) return { etag };
    return { etag, json: JSON.stringify(rowsFor(id, version(id))) };
  };
  const transport: Transport = async (call) => answer(call);
  return { version, bump: (id: string) => versions.set(id, version(id) + 1), answer, transport };
}

function fetchKey(key: WsoKey) {
  return freshAnswer(fetchApiWsoRecordsTagged(null, key.wso, key.ageCategory, key.gender));
}

const wsoKeysArb = fc.uniqueArray(
  fc.record(
    {
      wso: fc.oneof(fc.constantFrom('Carolina', 'Florida', '__proto__', ''), hostileStringArb),
      ageCategory: fc.constantFrom('Senior', 'Junior', undefined),
      gender: fc.constantFrom('Men', 'Women', undefined),
    },
    { requiredKeys: ['wso'] },
  ),
  { minLength: 1, maxLength: 4, selector: (key) => keyId(key) },
);

const cacheFaultArb: fc.Arbitrary<TransportFault> = fc.oneof(
  settlingTransportFaultArb.filter(
    (fault) => fault.kind !== 'garbage' || !(isObject(fault.value) && ('body' in fault.value || 'json' in fault.value)),
  ),
  fc.constantFrom<TransportFault>(
    { kind: 'garbage', value: {} },
    { kind: 'garbage', value: { etag: null } },
    { kind: 'garbage', value: { etag: '"stale"' } },
  ),
);

type CacheOp =
  | { kind: 'fetch'; key: number; fault: TransportFault }
  | { kind: 'bump'; key: number }
  | { kind: 'clear' };

function cacheOpArb(keyCount: number): fc.Arbitrary<CacheOp> {
  const key = fc.nat({ max: keyCount - 1 });
  return fc.oneof(
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('fetch' as const), key, fault: cacheFaultArb }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('bump' as const), key }) },
    { weight: 1, arbitrary: fc.constant<CacheOp>({ kind: 'clear' }) },
  );
}

function expectFromKey(rows: readonly ApiWsoRecordRow[], id: string, newest: number) {
  expect(rows).toHaveLength(1);
  expect(itemAt(rows, 0).wso).toBe(id);
  expect(itemAt(rows, 0).total_record).toBeLessThanOrEqual(newest);
}

describe('validator cache under transport faults (chaos)', () => {
  it('never answers with another key\'s body, and a healthy call always gets the current one', async () => {
    await fc.assert(
      fc.asyncProperty(
        wsoKeysArb.chain((keys) => fc.tuple(fc.constant(keys), fc.array(cacheOpArb(keys.length), { maxLength: 12 }))),
        async ([keys, ops]) => {
          resetServerClockForTests();
          clearHttpValidatorCache();
          const server = createServer();
          const ids = keys.map(keyId);
          for (const op of ops) {
            if (op.kind === 'bump') {
              server.bump(itemAt(ids, op.key));
              continue;
            }
            if (op.kind === 'clear') {
              clearHttpValidatorCache();
              continue;
            }
            const run = install(server.transport, [op.fault]);
            const outcome = await outcomeOf(fetchKey(itemAt(keys, op.key)));
            const id = itemAt(ids, op.key);
            const healthyRun = dataCalls(run).every(({ fault }) => fault.kind === 'pass');
            if (healthyRun) {
              expect(outcome).toEqual({ ok: true, value: rowsFor(id, server.version(id)) });
            } else if (outcome.ok) {
              expectFromKey(outcome.value as ApiWsoRecordRow[], id, server.version(id));
            } else {
              expect(outcome.error).toBeInstanceOf(Error);
            }
          }
          install(server.transport, []);
          for (const [index, key] of keys.entries()) {
            await expect(fetchKey(key)).resolves.toEqual(rowsFor(itemAt(ids, index), server.version(itemAt(ids, index))));
          }
        },
      ),
    );
  });

  it('answers overlapping revalidations in any order with this key\'s body, never going back a version', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        wsoKeysArb.chain((keys) =>
          fc.tuple(
            fc.constant(keys),
            fc.array(
              fc.oneof(
                fc.record({ kind: fc.constant('fetch' as const), key: fc.nat({ max: keys.length - 1 }) }),
                fc.record({ kind: fc.constant('bump' as const), key: fc.nat({ max: keys.length - 1 }) }),
              ),
              { minLength: 1, maxLength: 10 },
            ),
          ),
        ),
        async (s, [keys, ops]) => {
          resetServerClockForTests();
          clearHttpValidatorCache();
          const server = createServer();
          const ids = keys.map(keyId);
          setApiTransportForTests(async (call) => {
            const answer = server.answer(call);
            return isClockCall(call) ? answer : s.schedule(Promise.resolve(answer), call.fn);
          });
          const resolved = new Map<string, number[]>();
          const work = ops.map((op) =>
            s.schedule(Promise.resolve(), op.kind).then(async () => {
              const id = itemAt(ids, op.key);
              if (op.kind === 'bump') {
                server.bump(id);
                return;
              }
              const rows = await fetchKey(itemAt(keys, op.key));
              expectFromKey(rows, id, server.version(id));
              resolved.set(id, [...(resolved.get(id) ?? []), itemAt(rows, 0).total_record ?? -1]);
            }),
          );
          const settled = await s.waitFor(Promise.allSettled(work));
          await s.waitAll();
          const failed = settled.find((result) => result.status === 'rejected');
          if (failed) throw failed.reason;
          for (const versions of resolved.values()) {
            expect(versions).toEqual([...versions].sort((a, b) => a - b));
          }
          setApiTransportForTests(server.transport);
          for (const [index, key] of keys.entries()) {
            await expect(fetchKey(key)).resolves.toEqual(rowsFor(itemAt(ids, index), server.version(itemAt(ids, index))));
          }
        },
      ),
    );
  });
});
