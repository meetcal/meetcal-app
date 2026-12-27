import AsyncStorage from '@react-native-async-storage/async-storage';
import type { NetInfoState } from '@react-native-community/netinfo';
import * as Effect from 'effect/Effect';
import * as fc from 'fast-check';

import { withTransportFaults, type TransportFault } from '@/lib/api/chaos-transport';
import { isClockCall } from '@/test-support/json-transport-stub';
import { setApiTransportForTests, type ApiCall } from '@/lib/api/transport';
import { answering, type PromisedTransport } from '@/test-support/promised-transport';
import { hostileStringArb } from '@/test-support/arbitraries';

export type { TransportFault } from '@/lib/api/chaos-transport';

export const HTTP_FAULT_STATUSES = [400, 401, 403, 404, 408, 409, 413, 429, 500, 502, 503, 504, 560] as const;

export const settlingTransportFaultArb: fc.Arbitrary<TransportFault> = fc.oneof(
  { weight: 4, arbitrary: fc.constant<TransportFault>({ kind: 'pass' }) },
  { weight: 2, arbitrary: fc.constant<TransportFault>({ kind: 'network' }) },
  {
    weight: 2,
    arbitrary: fc.constantFrom(...HTTP_FAULT_STATUSES).map((status): TransportFault => ({ kind: 'status', status })),
  },
  { weight: 1, arbitrary: fc.constant<TransportFault>({ kind: 'transient' }) },
  {
    weight: 1,
    arbitrary: fc
      .oneof(fc.jsonValue({ maxDepth: 3 }), hostileStringArb, fc.constant(undefined))
      .map((value): TransportFault => ({ kind: 'garbage', value })),
  },
  { weight: 1, arbitrary: fc.constant<TransportFault>({ kind: 'truncate' }) },
);

export const transportFaultArb: fc.Arbitrary<TransportFault> = fc.oneof(
  { weight: 8, arbitrary: settlingTransportFaultArb },
  { weight: 1, arbitrary: fc.constant<TransportFault>({ kind: 'hang' }) },
  {
    weight: 1,
    arbitrary: fc.integer({ min: 1, max: 30_000 }).map((ms): TransportFault => ({ kind: 'delay', ms })),
  },
);

export function faultPlanArb<T>(fault: fc.Arbitrary<T>, maxLength = 8): fc.Arbitrary<T[]> {
  return fc.array(fault, { maxLength });
}

function planCursor<T>(plan: readonly T[], healthy: T): () => T {
  let next = 0;
  return () => {
    const planned = plan[next];
    if (planned === undefined) return healthy;
    next += 1;
    return planned;
  };
}

export type ChaosTransport = {
  calls: { call: ApiCall; fault: TransportFault; stopped: boolean }[];
  restore: () => void;
};

export function installChaosTransport(
  inner: PromisedTransport,
  plan: readonly TransportFault[],
  { faultClockCalls = false }: { faultClockCalls?: boolean } = {},
): ChaosTransport {
  const nextFault = planCursor<TransportFault>(plan, { kind: 'pass' });
  const calls: ChaosTransport['calls'] = [];
  const faulty = withTransportFaults(answering(inner), (call) => {
    const fault: TransportFault =
      !faultClockCalls && isClockCall(call) ? { kind: 'pass' } : nextFault();
    calls.push({ call, fault, stopped: false });
    return fault;
  });
  setApiTransportForTests((call) =>
    faulty(call).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          for (const sent of calls) if (sent.call === call) sent.stopped = true;
        }),
      ),
    ),
  );
  return { calls, restore: () => setApiTransportForTests(null) };
}

export type StorageFault =
  | { kind: 'pass' }
  | { kind: 'reject' }
  | { kind: 'quota' }
  | { kind: 'lose-write' }
  | { kind: 'corrupt-read'; value: string };

export const storageFaultArb: fc.Arbitrary<StorageFault> = fc.oneof(
  { weight: 4, arbitrary: fc.constant<StorageFault>({ kind: 'pass' }) },
  { weight: 1, arbitrary: fc.constant<StorageFault>({ kind: 'reject' }) },
  { weight: 1, arbitrary: fc.constant<StorageFault>({ kind: 'quota' }) },
  { weight: 1, arbitrary: fc.constant<StorageFault>({ kind: 'lose-write' }) },
  {
    weight: 1,
    arbitrary: fc
      .oneof(hostileStringArb, fc.jsonValue({ maxDepth: 2 }).map((value) => JSON.stringify(value)))
      .map((value): StorageFault => ({ kind: 'corrupt-read', value })),
  },
);

function storageError(fault: StorageFault): Error | null {
  if (fault.kind === 'reject') return new Error('chaos: storage unavailable');
  if (fault.kind === 'quota') return new Error('database or disk is full (code 13 SQLITE_FULL)');
  return null;
}

const READS = ['getItem', 'getMany', 'getAllKeys'] as const;
const WRITES = ['setItem', 'setMany', 'removeItem', 'removeMany', 'clear'] as const;

type AsyncStorageMock = Record<(typeof READS)[number] | (typeof WRITES)[number], jest.Mock>;

export type StorageChaos = {
  calls: { method: string; fault: StorageFault }[];
  restore: () => void;
};

export function installStorageChaos(plan: readonly StorageFault[]): StorageChaos {
  const storage = AsyncStorage as unknown as AsyncStorageMock;
  const nextFault = planCursor<StorageFault>(plan, { kind: 'pass' });
  const calls: StorageChaos['calls'] = [];
  const originals = new Map<string, (...args: unknown[]) => unknown>();

  for (const method of [...READS, ...WRITES]) {
    const original = storage[method].getMockImplementation() as (...args: unknown[]) => unknown;
    originals.set(method, original);
    const isWrite = (WRITES as readonly string[]).includes(method);
    storage[method].mockImplementation(async (...args: unknown[]) => {
      const fault = nextFault();
      calls.push({ method, fault });
      const error = storageError(fault);
      if (error) throw error;
      if (isWrite && fault.kind === 'lose-write') return null;
      const result = await original(...args);
      if (!isWrite && fault.kind === 'corrupt-read') {
        if (method === 'getItem') return result === null ? null : fault.value;
        if (method === 'getMany') {
          return Object.fromEntries(
            Object.entries(result as Record<string, string | null>).map(([key, value]) => [
              key,
              value === null ? null : fault.value,
            ]),
          );
        }
      }
      return result;
    });
  }

  return {
    calls,
    restore: () => {
      for (const [method, original] of originals) {
        storage[method as keyof AsyncStorageMock].mockImplementation(original);
      }
    },
  };
}

export function createChaosSecureStore() {
  const data = new Map<string, string>();
  let nextFault = planCursor<StorageFault>([], { kind: 'pass' });
  const take = () => {
    const fault = nextFault();
    const error = storageError(fault);
    if (error) throw error;
    return fault;
  };
  return {
    data,
    setFaults(plan: readonly StorageFault[]) {
      nextFault = planCursor<StorageFault>(plan, { kind: 'pass' });
    },
    reset() {
      data.clear();
      nextFault = planCursor<StorageFault>([], { kind: 'pass' });
    },
    getItemAsync: jest.fn(async (key: string) => {
      const fault = take();
      const value = data.get(key) ?? null;
      return fault.kind === 'corrupt-read' && value !== null ? fault.value : value;
    }),
    setItemAsync: jest.fn(async (key: string, value: string) => {
      if (take().kind !== 'lose-write') data.set(key, value);
    }),
    deleteItemAsync: jest.fn(async (key: string) => {
      if (take().kind !== 'lose-write') data.delete(key);
    }),
  };
}

export type TokenFault = { kind: 'token' } | { kind: 'null' } | { kind: 'throw' } | { kind: 'empty' };

export const tokenFaultArb: fc.Arbitrary<TokenFault> = fc.oneof(
  { weight: 4, arbitrary: fc.constant<TokenFault>({ kind: 'token' }) },
  { weight: 1, arbitrary: fc.constant<TokenFault>({ kind: 'null' }) },
  { weight: 1, arbitrary: fc.constant<TokenFault>({ kind: 'throw' }) },
  { weight: 1, arbitrary: fc.constant<TokenFault>({ kind: 'empty' }) },
);

export function chaosGetToken(token: string, plan: readonly TokenFault[]): jest.Mock<Promise<string | null>, []> {
  const nextFault = planCursor<TokenFault>(plan, { kind: 'token' });
  return jest.fn(async () => {
    const fault = nextFault();
    if (fault.kind === 'throw') throw new Error('chaos: Clerk could not refresh the session');
    if (fault.kind === 'null') return null;
    if (fault.kind === 'empty') return '';
    return token;
  });
}

export const netInfoStateArb: fc.Arbitrary<NetInfoState> = fc
  .record({
    isConnected: fc.constantFrom(true, false, null),
    isInternetReachable: fc.constantFrom(true, false, null, undefined),
    type: fc.constantFrom('wifi', 'cellular', 'none', 'unknown'),
  })
  .map((state) => ({ details: null, ...state }) as unknown as NetInfoState);
