import AsyncStorage from '@react-native-async-storage/async-storage';
import * as fc from 'fast-check';

import type { AthleteMeetResult } from '@/data/types/athletes';
import { jsonTransportStub } from '@/test-support/json-transport-stub';
import { mapApiAthletes, mapApiLiftingResult } from '@/lib/api/api-athlete-mappers';
import { NAMES_QUERY_CHUNK_SIZE } from '@/lib/api/results-api';
import type { ApiCall, Transport } from '@/lib/api/transport';
import { prefetchMeetData, warmMeetData } from '@/lib/database/meet-manager';
import { HISTORY_DEFERRED_RETRY_DELAY_MS, planAthleteHistory, runAthleteHistory } from '@/lib/database/athlete-history-download';
import { findAthleteNamesWithoutHistory, getAllCachedLiftingResultsForAthlete } from '@/lib/database/athlete-history-store';
import { markMeetExplicitlyDownloaded } from '@/lib/database/meet-downloads-registry';
import { corruptedArb, hostileStringArb } from '@/test-support/arbitraries';
import {
  faultPlanArb,
  installChaosTransport,
  installStorageChaos,
  storageFaultArb,
  transportFaultArb,
  type ChaosTransport,
  type StorageFault,
  type TransportFault,
} from '@/test-support/chaos';
import { itemAt, valueAt } from '@/test-support/checked-access';
import { isPremiumCall, setAccessPassSource } from '@/lib/api/premium-queries';
import { subscribeTestUser } from '@/test-support/subscriber';

beforeEach(subscribeTestUser);

jest.mock('@/lib/networkUtils', () => ({ isNetworkAvailable: jest.fn(async () => true) }));

jest.mock('@/lib/database/queries', () => ({
  fetchSchedule: jest.fn(async () => []),
  fetchAthletesWithSession: jest.fn(async () => []),
}));

jest.setTimeout(Math.max(60_000, (fc.readConfigureGlobal().numRuns ?? 100) * 250));

const MEET = 'Chaos Download Meet';
const ETAG = '"package-v1"';
const BY_NAMES = 'results:byNames';
const SERVER_LATENCY_MS = 50;
const ETAG_KEY = '@meet_package_etag_v1';
const HISTORY_SYNCED_AT_KEY = '@meet_history_synced_at_v1';
const HISTORY_PENDING_KEY = '@meet_history_pending_v1';

function athleteName(index: number): string {
  return `Lifter ${String(index).padStart(3, '0')}`;
}

function serverRows(name: string): Record<string, unknown>[] {
  const index = Number(name.slice(-3));
  return Array.from({ length: index % 3 }, (_, n) => ({
    id: index * 10 + n,
    event_id: `event-${index}-${n}`,
    meet: `Past Meet ${n}`,
    date: `2025-0${n + 1}-15`,
    name,
    age: 'Open',
    body_weight: 88.5,
    snatch1: 100,
    snatch2: -105,
    snatch3: 105,
    snatch_best: 105,
    cj1: 125,
    cj2: null,
    cj3: 130,
    cj_best: 130,
    total: 235,
  }));
}

function expectedHistory(name: string): AthleteMeetResult[] {
  return serverRows(name).map((row) => mapApiLiftingResult(row as never));
}

function packageFor(names: readonly string[]) {
  return {
    meet: {
      id: 'chaos-meet',
      name: MEET,
      federation: 'USAW',
      status: 'upcoming',
      start_date: '2026-10-01',
      end_date: '2026-10-02',
      time_zone: 'America/New_York',
      venue_name: 'v',
      venue_street: 's',
      venue_city: 'c',
      venue_state: 'OH',
      venue_zip: '43215',
      venue_map_pdf_url: null,
      venue_map_apple_url: null,
    },
    schedule: [
      {
        date: '2026-10-01',
        sessions: [
          {
            session_id: 1,
            start_time: '09:00:00',
            weigh_in_time: '07:00:00',
            platforms: [{ platform: 'Red', weight_class: '89' }],
          },
        ],
      },
    ],
    athletes: names.map((name, index) => ({
      member_id: String(index + 1),
      name,
      age: 30,
      club: 'Club',
      wso: null,
      gender: 'Male',
      weight_class: '89',
      entry_total: 250,
      adaptive: false,
      session: {
        session_number: 1,
        session_platform: 'Red',
        date: '2026-10-01',
        start_time: '09:00:00',
        weigh_in_time: '07:00:00',
      },
    })),
    meet_results: [],
    year_bests: [],
  };
}

type ServerState = {
  chaos: ChaosTransport | null;
  inFlight: number;
  maxInFlight: number;
  overlapped: boolean;
};

function backend(names: readonly string[], state: ServerState): Transport {
  const rows = jsonTransportStub((path, query) => {
    if (path !== '/lifting-results/by-names') throw new Error(`unrouted ${path}`);
    return valueAt(query, 'names').split(',').flatMap(serverRows);
  });
  const pkg = JSON.stringify(packageFor(names));
  const byNamesStarted = () => state.chaos?.calls.filter(({ call }) => call.fn === BY_NAMES).length ?? 0;

  return async (call: ApiCall) => {
    if (call.fn === 'meets:packageForMeet') {
      return call.args.ifNoneMatch === ETAG ? { etag: ETAG } : { etag: ETAG, json: pkg };
    }
    if (call.fn !== BY_NAMES) return rows(call);
    const startedBefore = byNamesStarted();
    state.inFlight += 1;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    try {
      await latency(call.signal);
      return await rows(call);
    } finally {
      state.inFlight -= 1;
      if (byNamesStarted() !== startedBefore) state.overlapped = true;
    }
  };
}

function latency(signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, SERVER_LATENCY_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isRetryable(fault: TransportFault): boolean {
  return fault.kind === 'transient' || (fault.kind === 'status' && (fault.status === 429 || fault.status === 503));
}

function getsNoAnswer(fault: TransportFault): boolean {
  return fault.kind === 'network' || fault.kind === 'hang';
}

function mayDefer(fault: TransportFault): boolean {
  return getsNoAnswer(fault) || fault.kind === 'delay' || fault.kind === 'truncate' || fault.kind === 'garbage';
}

function assertRetryPolicy(chaos: ChaosTransport): void {
  const requests = chaos.calls
    .filter(({ call }) => call.fn === BY_NAMES)
    .map(({ call, fault }, index) => ({ batch: (call.args.names as string[]).join('|'), fault, index }));
  const byBatch = new Map<string, typeof requests>();
  for (const request of requests) {
    byBatch.set(request.batch, [...(byBatch.get(request.batch) ?? []), request]);
  }
  let lastFirstPhaseIndex = -1;
  const deferredStarts: number[] = [];
  for (const attempts of byBatch.values()) {
    const phases: (typeof requests)[] = [];
    let i = 0;
    while (i < attempts.length) {
      const attempt = itemAt(attempts, i);
      const phase = [attempt];
      if (isRetryable(attempt.fault)) {
        expect(attempts[i + 1]?.index).toBe(attempt.index + 1);
        phase.push(itemAt(attempts, i + 1));
      }
      phases.push(phase);
      i += phase.length;
    }
    expect(phases.length).toBeLessThanOrEqual(2);
    const firstEnd = itemAt(itemAt(phases, 0), -1);
    lastFirstPhaseIndex = Math.max(lastFirstPhaseIndex, firstEnd.index);
    if (phases.length === 2) {
      expect(mayDefer(firstEnd.fault)).toBe(true);
      deferredStarts.push(itemAt(itemAt(phases, 1), 0).index);
    } else {
      expect(getsNoAnswer(firstEnd.fault)).toBe(false);
    }
  }
  for (const start of deferredStarts) expect(start).toBeGreaterThan(lastFirstPhaseIndex);
}

function pendingNames(): unknown {
  return (storedJson(HISTORY_PENDING_KEY)[MEET] as { names?: unknown } | undefined)?.names;
}

function storedJson(key: string): Record<string, unknown> {
  const raw = (AsyncStorage as unknown as { __INTERNAL_MOCK_STORAGE__: Record<string, string> })
    .__INTERNAL_MOCK_STORAGE__[key];
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function historyComplete(names: readonly string[]): Promise<boolean> {
  for (const name of names) {
    const cached = await getAllCachedLiftingResultsForAthlete(name);
    if (JSON.stringify(cached) !== JSON.stringify(expectedHistory(name))) return false;
  }
  return true;
}

const FULL_PREFETCH_DELAY_MS = 5_000;

async function runDownload(entry: 'prefetch' | 'warm'): Promise<'resolved' | 'rejected'> {
  let start: Promise<unknown>;
  if (entry === 'prefetch') {
    start = prefetchMeetData(MEET);
  } else {
    try {
      await warmMeetData(MEET);
    } catch {
      return 'rejected';
    }
    jest.advanceTimersByTime(FULL_PREFETCH_DELAY_MS - 1);
    jest.advanceTimersByTime(1);
    start = prefetchMeetData(MEET);
  }
  let outcome: 'resolved' | 'rejected' | null = null;
  void start.then(
    () => {
      outcome = 'resolved';
    },
    () => {
      outcome = 'rejected';
    },
  );
  for (let i = 0; i < 400 && outcome === null; i++) await jest.advanceTimersByTimeAsync(250);
  if (outcome === null) throw new Error('download did not settle');
  return outcome;
}

beforeEach(async () => {
  jest.useFakeTimers();
  await AsyncStorage.clear();
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    jest.spyOn(console, method).mockImplementation(() => {});
  }
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function checkDownloadUnderChaos(
  athleteCount: number,
  entry: 'prefetch' | 'warm',
  transportPlan: TransportFault[],
  storagePlan: StorageFault[],
): Promise<void> {
    await AsyncStorage.clear();
    const names = Array.from({ length: athleteCount }, (_, i) => athleteName(i));
    expect(mapApiAthletes(packageFor(names).athletes as never, 'test')).toHaveLength(athleteCount);
    if (entry === 'warm') await markMeetExplicitlyDownloaded(MEET, true);

    const state: ServerState = { chaos: null, inFlight: 0, maxInFlight: 0, overlapped: false };
    state.chaos = installChaosTransport(backend(names, state), transportPlan);
    const storageChaos = installStorageChaos(storagePlan);
    let outcome: 'resolved' | 'rejected';
    try {
      outcome = await runDownload(entry);
    } finally {
      storageChaos.restore();
      state.chaos.restore();
    }

    expect(state.maxInFlight).toBeLessThanOrEqual(1);
    expect(state.overlapped).toBe(false);
    assertRetryPolicy(state.chaos);

    const plausibleWrongAnswer = transportPlan.some(
      (fault) => fault.kind === 'garbage' && Array.isArray(fault.value),
    );
    const claimed = outcome === 'resolved' || storedJson(HISTORY_SYNCED_AT_KEY)[MEET] !== undefined;
    if (claimed) {
      expect(await findAthleteNamesWithoutHistory(names)).toEqual([]);
      if (!plausibleWrongAnswer) expect(await historyComplete(names)).toBe(true);
    }

    const healthy: ServerState = { chaos: null, inFlight: 0, maxInFlight: 0, overlapped: false };
    healthy.chaos = installChaosTransport(backend(names, healthy), []);
    try {
      expect(await runDownload('prefetch')).toBe('resolved');
    } finally {
      healthy.chaos.restore();
    }
    expect(healthy.maxInFlight).toBeLessThanOrEqual(1);
    expect(await findAthleteNamesWithoutHistory(names)).toEqual([]);
    if (!plausibleWrongAnswer) expect(await historyComplete(names)).toBe(true);
    expect(storedJson(ETAG_KEY)[MEET]).toBe(ETAG);
}

describe('offline meet download under transport and storage chaos', () => {
  it('keeps history batches sequential, retries only as allowed, marks only complete downloads, and recovers', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: NAMES_QUERY_CHUNK_SIZE * 2 + 5 }),
        fc.constantFrom('prefetch' as const, 'warm' as const),
        faultPlanArb(transportFaultArb, 8),
        faultPlanArb(storageFaultArb, 10),
        checkDownloadUnderChaos,
      ),
    );
  });

  it('does not count a batch the client timed out as still in flight', async () => {
    await checkDownloadUnderChaos(41, 'prefetch', [{ kind: 'pass' }, { kind: 'delay', ms: 9950 }], []);
  });

  it('a 304 revalidation over any stored history-stamp bytes still fills in missing history', async () => {
    const stampBytesArb = fc.oneof(
      hostileStringArb,
      fc.jsonValue({ maxDepth: 2 }).map((value) => JSON.stringify(value)),
      corruptedArb({ [MEET]: 1_700_000_000_000, Other: 5 }).map((value) => JSON.stringify(value) ?? ''),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 12 }),
        stampBytesArb,
        fc.array(fc.nat(), { maxLength: 4 }),
        async (athleteCount, stampBytes, dropped) => {
          await AsyncStorage.clear();
          const names = Array.from({ length: athleteCount }, (_, i) => athleteName(i));
          const state: ServerState = { chaos: null, inFlight: 0, maxInFlight: 0, overlapped: false };
          state.chaos = installChaosTransport(backend(names, state), []);
          try {
            expect(await runDownload('prefetch')).toBe('resolved');
            for (const index of dropped) {
              await AsyncStorage.removeItem(`meetcal_athlete_history_${athleteName(index % athleteCount).toLowerCase()}`);
            }
            await AsyncStorage.setItem(HISTORY_SYNCED_AT_KEY, stampBytes);
            expect(await runDownload('prefetch')).toBe('resolved');
          } finally {
            state.chaos.restore();
          }
          const packageCalls = state.chaos.calls.filter(({ call }) => call.fn === 'meets:packageForMeet');
          expect(packageCalls[1]?.call.args.ifNoneMatch).toBe(ETAG);
          expect(await historyComplete(names)).toBe(true);
        },
      ),
    );
  });

  it('a by-names batch answered with no rows completes with empty history blobs', async () => {
    const names = [athleteName(0), athleteName(1)];
    const state: ServerState = { chaos: null, inFlight: 0, maxInFlight: 0, overlapped: false };
    state.chaos = installChaosTransport(backend(names, state), [
      { kind: 'pass' },
      { kind: 'garbage', value: [] },
    ]);
    try {
      expect(await runDownload('prefetch')).toBe('resolved');
    } finally {
      state.chaos.restore();
    }
    expect(await findAthleteNamesWithoutHistory(names)).toEqual([]);
    expect(await getAllCachedLiftingResultsForAthlete(athleteName(1))).toEqual([]);
    expect(storedJson(ETAG_KEY)[MEET]).toBe(ETAG);
  });

  it('a warmed meet whose deferred download hits a network failure retries the batch once after the pass', async () => {
    const names = [athleteName(0)];
    await markMeetExplicitlyDownloaded(MEET, true);
    const state: ServerState = { chaos: null, inFlight: 0, maxInFlight: 0, overlapped: false };
    state.chaos = installChaosTransport(backend(names, state), [{ kind: 'pass' }, { kind: 'network' }]);
    try {
      expect(await runDownload('warm')).toBe('resolved');
    } finally {
      state.chaos.restore();
    }
    expect(state.chaos.calls.filter(({ call }) => call.fn === BY_NAMES)).toHaveLength(2);
    assertRetryPolicy(state.chaos);
    expect(await historyComplete(names)).toBe(true);
    expect(storedJson(ETAG_KEY)[MEET]).toBe(ETAG);
    expect(storedJson(HISTORY_SYNCED_AT_KEY)[MEET]).toBeDefined();
    expect(pendingNames()).toBeUndefined();
  });

  it('a warmed meet of a lapsed subscriber fails its download without sending a premium read', async () => {
    setAccessPassSource(null);
    await markMeetExplicitlyDownloaded(MEET, true);
    const state: ServerState = { chaos: null, inFlight: 0, maxInFlight: 0, overlapped: false };
    state.chaos = installChaosTransport(backend([athleteName(0)], state), []);
    try {
      expect(await runDownload('warm')).toBe('rejected');
    } finally {
      state.chaos.restore();
    }
    expect(state.chaos.calls.filter(({ call }) => isPremiumCall(call.fn, call.args))).toEqual([]);
    expect(storedJson(ETAG_KEY)[MEET]).toBeUndefined();
  });

  it.each([
    ['tries a batch again whose pass could not be fetched', () => Promise.reject(new Error('Network request failed')), true],
    ['gives up on a batch whose pass the server refused', () => Promise.resolve(null), false],
  ])('%s', async (_title, failedPassFetch, downloads) => {
    const names = [athleteName(1)];
    const fetchesForTheFirstTry = 2;
    let fetches = 0;
    setAccessPassSource(() => {
      fetches += 1;
      if (fetches <= fetchesForTheFirstTry) return failedPassFetch();
      return Promise.resolve({ pass: 'p1', rotatesAt: Date.now() + 60_000 });
    });
    const state: ServerState = { chaos: null, inFlight: 0, maxInFlight: 0, overlapped: false };
    state.chaos = installChaosTransport(backend(names, state), []);
    try {
      const history = await planAthleteHistory(MEET, names, { packageChanged: true, force: true });
      const download = runAthleteHistory(MEET, history, () => {});
      await jest.advanceTimersByTimeAsync(HISTORY_DEFERRED_RETRY_DELAY_MS + SERVER_LATENCY_MS);
      await expect(download).resolves.toBe(downloads);
    } finally {
      state.chaos.restore();
    }
    expect(state.chaos.calls.filter(({ call }) => call.fn === BY_NAMES)).toHaveLength(downloads ? 1 : 0);
    expect(await historyComplete(names)).toBe(downloads);
  });

  it('a warmed meet whose batch gets no answer twice asks twice and marks nothing complete', async () => {
    const names = [athleteName(0)];
    await markMeetExplicitlyDownloaded(MEET, true);
    const state: ServerState = { chaos: null, inFlight: 0, maxInFlight: 0, overlapped: false };
    state.chaos = installChaosTransport(backend(names, state), [
      { kind: 'pass' },
      { kind: 'network' },
      { kind: 'network' },
    ]);
    try {
      expect(await runDownload('warm')).toBe('rejected');
    } finally {
      state.chaos.restore();
    }
    expect(state.chaos.calls.filter(({ call }) => call.fn === BY_NAMES)).toHaveLength(2);
    assertRetryPolicy(state.chaos);
    expect(storedJson(ETAG_KEY)[MEET]).toBe(ETAG);
    expect(storedJson(HISTORY_SYNCED_AT_KEY)[MEET]).toBeUndefined();
    expect(pendingNames()).toEqual(names);
  });

  it('retries a batch once after a 429, then gives up on a second', async () => {
    const names = Array.from({ length: NAMES_QUERY_CHUNK_SIZE + 1 }, (_, i) => athleteName(i));
    const state: ServerState = { chaos: null, inFlight: 0, maxInFlight: 0, overlapped: false };
    state.chaos = installChaosTransport(backend(names, state), [
      { kind: 'pass' },
      { kind: 'status', status: 429 },
      { kind: 'status', status: 429 },
    ]);
    try {
      expect(await runDownload('prefetch')).toBe('rejected');
    } finally {
      state.chaos.restore();
    }
    const byNames = state.chaos.calls.filter(({ call }) => call.fn === BY_NAMES);
    expect(byNames.map(({ fault }) => fault.kind)).toEqual(['status', 'status', 'pass']);
    assertRetryPolicy(state.chaos);
    expect(storedJson(ETAG_KEY)[MEET]).toBe(ETAG);
    expect(storedJson(HISTORY_SYNCED_AT_KEY)[MEET]).toBeUndefined();
    expect(pendingNames()).toEqual(names.slice(0, NAMES_QUERY_CHUNK_SIZE));
  });
});
