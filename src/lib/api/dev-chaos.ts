import { withTransportFaults, type TransportFault } from '@/lib/api/chaos-transport';
import type { ApiCall, Transport } from '@/lib/api/transport';
import { devLog } from '@/lib/logger';

export type ChaosFaultKind = Exclude<TransportFault['kind'], 'pass'>;

export type ChaosConfig = {
  rate: number;
  latencyMs: { min: number; max: number };
  kinds?: readonly ChaosFaultKind[];
};

export const DEFAULT_CHAOS_KINDS: readonly ChaosFaultKind[] = ['network', 'status', 'transient', 'delay', 'truncate'];

export const CHAOS_STATUSES: readonly number[] = [503, 500, 429];

export const CHAOS_GARBAGE = '<html><body>Sign in to Wi-Fi</body></html>';

const ALL_KINDS: ReadonlySet<string> = new Set<ChaosFaultKind>([
  'network',
  'hang',
  'delay',
  'status',
  'transient',
  'garbage',
  'truncate',
]);

const CONFIG_KEYS: ReadonlySet<string> = new Set(['rate', 'latencyMs', 'kinds']);

function invalid(problem: string): Error {
  return new Error(`DEV_CONFIG.CHAOS: ${problem}`);
}

export function validateChaosConfig(config: ChaosConfig): ChaosConfig {
  if (typeof config !== 'object' || config === null) throw invalid('must be an object, or null to turn chaos off');
  for (const key of Object.keys(config)) {
    if (!CONFIG_KEYS.has(key)) throw invalid(`unknown key ${JSON.stringify(key)} (expected rate, latencyMs, kinds)`);
  }
  const { rate, latencyMs, kinds } = config;
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw invalid(`rate must be a number in [0, 1], got ${String(rate)}`);
  }
  if (typeof latencyMs !== 'object' || latencyMs === null) throw invalid('latencyMs must be { min, max }');
  const { min, max } = latencyMs;
  if (typeof min !== 'number' || !Number.isFinite(min) || min < 0) {
    throw invalid(`latencyMs.min must be a finite number >= 0, got ${String(min)}`);
  }
  if (typeof max !== 'number' || !Number.isFinite(max)) throw invalid(`latencyMs.max must be a finite number, got ${String(max)}`);
  if (min > max) throw invalid(`latencyMs.min (${min}) is greater than latencyMs.max (${max})`);
  if (kinds !== undefined) {
    if (!Array.isArray(kinds) || kinds.length === 0) throw invalid('kinds must be a non-empty list, or left out');
    for (const kind of kinds) {
      if (!ALL_KINDS.has(kind)) throw invalid(`unknown fault kind ${JSON.stringify(kind)}`);
    }
  }
  return config;
}

function pickOne<T>(items: readonly T[], random: () => number): T | undefined {
  return items[Math.min(items.length - 1, Math.floor(random() * items.length))];
}

export function pickChaosFault(config: ChaosConfig, call: ApiCall, random: () => number): TransportFault {
  if (call.kind === 'clock') return { kind: 'pass' };
  if (random() >= config.rate) return { kind: 'pass' };
  const kind = pickOne(config.kinds ?? DEFAULT_CHAOS_KINDS, random);
  if (kind === undefined) return { kind: 'pass' };
  switch (kind) {
    case 'delay': {
      const { min, max } = config.latencyMs;
      return { kind, ms: Math.min(max, min + Math.floor(random() * (max - min + 1))) };
    }
    case 'status': {
      const status = pickOne(CHAOS_STATUSES, random);
      return status === undefined ? { kind: 'pass' } : { kind, status };
    }
    case 'garbage':
      return { kind, value: CHAOS_GARBAGE };
    case 'network':
    case 'hang':
    case 'transient':
    case 'truncate':
      return { kind };
  }
}

function describeFault(fault: TransportFault): string {
  if (fault.kind === 'delay') return `delay ${fault.ms}ms`;
  if (fault.kind === 'status') return `status ${fault.status}`;
  return fault.kind;
}

export function withDevChaos(inner: Transport, config: ChaosConfig, random: () => number = Math.random): Transport {
  validateChaosConfig(config);
  return withTransportFaults(inner, (call) => {
    const fault = pickChaosFault(config, call, random);
    if (fault.kind !== 'pass') devLog(`[chaos] ${call.kind} ${call.path} (${call.fn}): ${describeFault(fault)}`);
    return fault;
  });
}
