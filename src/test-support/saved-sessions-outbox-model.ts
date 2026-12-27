import AsyncStorage from '@react-native-async-storage/async-storage';
import type { NetInfoState } from '@react-native-community/netinfo';
import * as fc from 'fast-check';

import { isClockCall } from '@/test-support/json-transport-stub';
import * as api from '@/lib/api/meetcal-api';
import * as savedSessionsApi from '@/lib/api/saved-sessions-api';
import { resetServerClockForTests } from '@/lib/api/server-clock';
import { TransportRequestError, type ApiCall } from '@/lib/api/transport';
import type { PromisedTransport } from '@/test-support/promised-transport';
import { MAX_RECONCILE_FETCHES } from '@/lib/saved-sessions-load';
import * as store from '@/lib/saved-sessions-store';
import type { SavedSession } from '@/lib/saved-sessions-store';
import {
  chaosGetToken,
  installChaosTransport,
  installStorageChaos,
  settlingTransportFaultArb,
  storageFaultArb,
  tokenFaultArb,
  transportFaultArb,
  type ChaosTransport,
  type StorageFault,
  type TokenFault,
  type TransportFault,
} from '@/test-support/chaos';
import { setNetInfoState } from '@/test-support/network';
import { promisedOutbox, type PromisedOutbox } from '@/test-support/promised-outbox';
import { itemAt } from '@/test-support/checked-access';

export type OutboxModule = PromisedOutbox;

export const OWNER = 'user_outbox_owner';
const OTHER_USER = 'user_outbox_other';
const MEETS = ['Spring Open', 'Fall Classic'] as const;
export type ModelMeet = (typeof MEETS)[number];
const SESSION_IDS: readonly string[] = MEETS.flatMap((meet) => [1, 2, 3].map((n) => `${meet}-${n}-Red`));
const RESET_ALL_KEY = '*';

export const LATE_LANDING_MS = 15_000;
const MAX_LATE_LANDING_MS = 60_000;
const MAX_CONVERGENCE_FLUSHES = 3;
const SETTLE_STEP_MS = 1_000;
const MAX_SETTLE_STEPS = 120;

function jwtFor(sub: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub })}.sig`;
}
export const OWNER_TOKEN = jwtFor(OWNER);

function subjectOf(token: string | undefined): string | null {
  const payload = token?.split('.')[1];
  if (!payload) return null;
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' && typeof (claims as { sub?: unknown }).sub === 'string'
      ? (claims as { sub: string }).sub
      : null;
  } catch {
    return null;
  }
}

function meetOf(id: string): ModelMeet {
  const meet = MEETS.find((candidate) => id.startsWith(`${candidate}-`));
  if (!meet) throw new Error(`no meet for ${id}`);
  return meet;
}

export function sessionBody(id: string, version: number, invalid = false): SavedSession {
  return {
    id,
    meet: meetOf(id) as SavedSession['meet'],
    sessionNumber: invalid ? 0 : Number(id.split('-')[1]),
    platform: 'Red',
    weightClass: '71kg',
    startTime: '10:00 AM',
    weighInTime: '8:00 AM',
    date: '2099-06-20',
    notes: `v${version}`,
    ...(version % 2 === 1 ? { athleteNames: [`Athlete ${version}`] } : {}),
  };
}

export type Wire = string;

function canonical(args: Record<string, unknown>): Wire {
  return JSON.stringify(
    Object.keys(args)
      .filter((key) => key !== 'sessionId' && args[key] !== undefined)
      .sort()
      .map((key) => [key, args[key]]),
  );
}

export function wireOf(outbox: OutboxModule, session: SavedSession): Wire {
  return canonical(outbox.toSavedSessionBody(session));
}

type Row = Record<string, unknown>;

class FakeServer {
  readonly accounts = new Map<string, Map<string, Row>>();
  private readonly revisions = new Map<string, number>();
  private readonly resets = new Map<string, number>();

  private static key(...parts: string[]): string {
    return JSON.stringify(parts);
  }

  private superseded(user: string, id: string, meets: unknown[], device: string, rev: number): boolean {
    if ((this.revisions.get(FakeServer.key(user, id, device)) ?? 0) >= rev) return true;
    return [...meets.map(String), RESET_ALL_KEY].some(
      (meet) => (this.resets.get(FakeServer.key(user, device, meet)) ?? 0) >= rev,
    );
  }

  rowsOf(user: string): Map<string, Row> {
    let rows = this.accounts.get(user);
    if (!rows) {
      rows = new Map();
      this.accounts.set(user, rows);
    }
    return rows;
  }

  apply(call: ApiCall): unknown {
    const user = subjectOf(call.token);
    if (!user) {
      throw new TransportRequestError(`${call.fn} unauthorized`, 401, JSON.stringify({ status: 401, error: 'unauthorized' }));
    }
    const rows = this.rowsOf(user);
    const { sessionId, device, rev, ackThrough: _ackThrough, ...rest } = call.args;
    const ordered = typeof device === 'string' && typeof rev === 'number' ? { device, rev } : null;
    const id = String(sessionId);
    const remember = () => {
      if (ordered) this.revisions.set(FakeServer.key(user, id, ordered.device), ordered.rev);
    };
    switch (call.fn) {
      case 'users:putSavedSession': {
        if (ordered && this.superseded(user, id, [rest.meet], ordered.device, ordered.rev)) {
          return { session_id: sessionId, updated_at: Date.now(), superseded: true };
        }
        const row: Row = {};
        for (const [key, value] of Object.entries(rest)) if (value !== undefined) row[key] = value;
        rows.set(id, row);
        remember();
        return { session_id: sessionId, updated_at: Date.now() };
      }
      case 'users:deleteSavedSession': {
        const meets = rows.has(id) ? [rows.get(id)?.meet] : [];
        if (ordered && this.superseded(user, id, meets, ordered.device, ordered.rev)) {
          return { deleted: false, superseded: true };
        }
        const deleted = rows.delete(id);
        remember();
        return { deleted };
      }
      case 'users:deleteSavedSessions': {
        const meet = typeof call.args.meet === 'string' ? call.args.meet : RESET_ALL_KEY;
        if (ordered && [meet, RESET_ALL_KEY].some((scope) =>
          (this.resets.get(FakeServer.key(user, ordered.device, scope)) ?? 0) >= ordered.rev)) {
          return { deleted_count: 0, superseded: true };
        }
        let deleted = 0;
        for (const [rowId, row] of rows) {
          if (call.args.meet !== undefined && row.meet !== call.args.meet) continue;
          if (ordered && (this.revisions.get(FakeServer.key(user, rowId, ordered.device)) ?? 0) > ordered.rev) continue;
          rows.delete(rowId);
          deleted += 1;
        }
        if (ordered) {
          const key = FakeServer.key(user, ordered.device, typeof call.args.meet === 'string' ? call.args.meet : RESET_ALL_KEY);
          this.resets.set(key, Math.max(this.resets.get(key) ?? 0, ordered.rev));
        }
        return { deleted_count: deleted };
      }
      default:
        throw new Error(`fake server: unexpected call to ${call.fn}`);
    }
  }

  wires(user: string): Map<string, Wire> {
    return new Map([...this.rowsOf(user)].map(([id, row]) => [id, canonical(row)]));
  }

  sessions(user: string): SavedSession[] {
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    return [...this.rowsOf(user)].map(([id, row]) => ({
      id,
      meet: row.meet as SavedSession['meet'],
      sessionNumber: row.session_number as number,
      platform: text(row.platform),
      weightClass: text(row.weight_class),
      startTime: text(row.start_time),
      weighInTime: '',
      date: text(row.date),
      ...(typeof row.notes === 'string' ? { notes: row.notes } : {}),
      ...(Array.isArray(row.athlete_names) ? { athleteNames: row.athlete_names as string[] } : {}),
    }));
  }
}

export type AnswerFault =
  | { kind: 'answer' }
  | { kind: 'lost'; how: 'network' | 'garbage' | 'bad-gateway' | 'timeout' }
  | { kind: 'late'; delayMs: number };

const lateArb: fc.Arbitrary<AnswerFault> = fc
  .integer({ min: 10_001, max: MAX_LATE_LANDING_MS })
  .map((delayMs): AnswerFault => ({ kind: 'late', delayMs }));

const answerFaultArb: fc.Arbitrary<AnswerFault> = fc.oneof(
  { weight: 4, arbitrary: fc.constant<AnswerFault>({ kind: 'answer' }) },
  {
    weight: 2,
    arbitrary: fc
      .constantFrom('network', 'garbage', 'bad-gateway', 'timeout')
      .map((how): AnswerFault => ({ kind: 'lost', how })),
  },
  { weight: 1, arbitrary: lateArb },
);

const settlingAnswerFaultArb: fc.Arbitrary<AnswerFault> = fc.oneof(
  { weight: 4, arbitrary: fc.constant<AnswerFault>({ kind: 'answer' }) },
  {
    weight: 2,
    arbitrary: fc.constantFrom('network', 'garbage', 'bad-gateway').map((how): AnswerFault => ({ kind: 'lost', how })),
  },
  { weight: 1, arbitrary: lateArb },
);

function abortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function untilAborted(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_, reject) => {
    if (signal?.aborted) reject(abortError());
    signal?.addEventListener('abort', () => reject(abortError()), { once: true });
  });
}

interface Landing {
  call: ApiCall;
  orphaned: boolean;
}

export interface Harness {
  server: FakeServer;
  outbox: OutboxModule;
  online: boolean;
  inFlight: Set<Landing>;
  landed: (Landing & { applied: boolean })[];
}

function land(h: Harness, landing: Landing): void {
  if (!h.inFlight.delete(landing)) return;
  const result = h.server.apply(landing.call) as { superseded?: unknown };
  h.landed.push({ ...landing, applied: result.superseded !== true });
}

export function serverTransport(
  h: Harness,
  answers: readonly AnswerFault[],
  gate?: (call: ApiCall) => Promise<unknown>,
  answered: AnswerFault[] = [],
  defer?: (landing: () => void) => void,
): PromisedTransport {
  let next = 0;
  return async (call) => {
    if (!h.online) throw new TypeError('Network request failed');
    if (isClockCall(call)) return Date.now();
    if (gate) await gate(call);
    const scripted = answers[next];
    if (scripted !== undefined) next += 1;
    const answer = scripted ?? ({ kind: 'answer' } as const);
    answered.push(answer);
    if (answer.kind === 'late') {
      const landing: Landing = { call, orphaned: false };
      h.inFlight.add(landing);
      if (defer) {
        defer(() => land(h, landing));
        throw new TypeError('Network request failed');
      }
      setTimeout(() => land(h, landing), answer.delayMs);
      return untilAborted(call.signal);
    }
    const result = h.server.apply(call);
    if (answer.kind === 'answer') return result;
    switch (answer.how) {
      case 'network':
        throw new TypeError('Network request failed');
      case 'garbage':
        return {};
      case 'bad-gateway':
        throw new TransportRequestError(`${call.fn} failed with 502`, 502, JSON.stringify({ status: 502 }));
      case 'timeout':
        return untilAborted(call.signal);
    }
  };
}

function loadOutbox(): OutboxModule {
  let loaded!: OutboxModule;
  jest.isolateModules(() => {
    jest.doMock('@react-native-async-storage/async-storage', () => AsyncStorage);
    jest.doMock('@/lib/api/meetcal-api', () => api);
    jest.doMock('@/lib/api/saved-sessions-api', () => savedSessionsApi);
    jest.doMock('@/lib/saved-sessions-store', () => store);
    loaded = promisedOutbox(require('@/lib/saved-sessions-outbox'));
  });
  return loaded;
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function settle<T>(promise: Promise<T>, label: string): Promise<T> {
  let outcome: { ok: true; value: T } | { ok: false; error: unknown } | null = null;
  promise.then(
    (value) => {
      outcome = { ok: true, value };
    },
    (error: unknown) => {
      outcome = { ok: false, error };
    },
  );
  for (let step = 0; step < MAX_SETTLE_STEPS; step += 1) {
    await flushMicrotasks();
    if (outcome) break;
    await jest.advanceTimersByTimeAsync(SETTLE_STEP_MS);
  }
  const settled = outcome as { ok: true; value: T } | { ok: false; error: unknown } | null;
  if (!settled) throw new Error(`${label} did not settle`);
  if (!settled.ok) throw settled.error;
  return settled.value;
}

export type Excuse = { kind: 'server'; wire: Wire | undefined } | { kind: 'any' };

export interface Model {
  intended: Map<string, Wire>;
  excused: Map<string, Excuse>;
  lastReset: Map<string, string>;
  revFloor: number;
  deviceRevFloor: Map<string, number>;
}

function emptyModel(): Model {
  return { intended: new Map(), excused: new Map(), lastReset: new Map(), revFloor: 0, deviceRevFloor: new Map() };
}

export type Intent =
  | { kind: 'save'; id: string; version: number; invalid?: boolean }
  | { kind: 'unsave'; id: string }
  | { kind: 'reset'; meet: ModelMeet | null };

function describeIntent(intent: Intent): string {
  if (intent.kind === 'save') return `save(${intent.id}, v${intent.version}${intent.invalid ? ', invalid' : ''})`;
  if (intent.kind === 'unsave') return `unsave(${intent.id})`;
  return `reset(${intent.meet ?? 'all'})`;
}

function idsCoveredBy(intent: Intent): string[] {
  if (intent.kind !== 'reset') return [intent.id];
  return SESSION_IDS.filter((id) => intent.meet === null || meetOf(id) === intent.meet);
}

function applyIntent(m: Model, h: Harness, intent: Intent): void {
  for (const id of idsCoveredBy(intent)) {
    m.excused.delete(id);
    if (intent.kind === 'save') {
      m.intended.set(id, wireOf(h.outbox, sessionBody(id, intent.version, intent.invalid)));
      m.lastReset.delete(id);
    } else {
      m.intended.delete(id);
      if (intent.kind === 'reset') m.lastReset.set(id, intent.meet ?? RESET_ALL_KEY);
      else m.lastReset.delete(id);
    }
  }
}

function markIntent(h: Harness, intent: Intent): Promise<number> {
  if (intent.kind === 'save') {
    return h.outbox.markSessionPut(OWNER, sessionBody(intent.id, intent.version, intent.invalid));
  }
  if (intent.kind === 'unsave') return h.outbox.markSessionDelete(OWNER, intent.id, meetOf(intent.id));
  return h.outbox.markResetPending(OWNER, intent.meet);
}

function excuse(m: Model, id: string, reason: Excuse): void {
  if (m.excused.get(id)?.kind === 'any') return;
  m.excused.set(id, reason);
}

function idsWrittenBy(call: ApiCall): string[] {
  if (call.fn !== 'users:deleteSavedSessions') return [String(call.args.sessionId)];
  return SESSION_IDS.filter((id) => call.args.meet === undefined || meetOf(id) === call.args.meet);
}

function rowAfter(call: ApiCall, id: string, rows: Map<string, Wire>): Wire | undefined {
  if (call.fn === 'users:putSavedSession') {
    const { device: _device, rev: _rev, ackThrough: _ackThrough, ...body } = call.args;
    return canonical(body);
  }
  if (call.fn === 'users:deleteSavedSession') return undefined;
  return rows.get(id);
}

function processLandings(m: Model, h: Harness): void {
  if (h.landed.length === 0) return;
  const rows = h.server.wires(OWNER);
  for (const landing of h.landed.splice(0)) {
    if (!landing.applied) continue;
    for (const id of idsWrittenBy(landing.call)) {
      const outcome: Excuse = { kind: 'server', wire: rowAfter(landing.call, id, rows) };
      if (landing.orphaned) excuse(m, id, outcome);
      else if (m.excused.get(id)?.kind === 'server') m.excused.set(id, outcome);
    }
  }
}

function isFinalStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 401 && status !== 429;
}

function processRefusals(m: Model, h: Harness, calls: ChaosTransport['calls'], cursor: { seen: number }): void {
  const rows = h.server.wires(OWNER);
  for (; cursor.seen < calls.length; cursor.seen += 1) {
    const { call, fault } = itemAt(calls, cursor.seen);
    if (fault.kind !== 'status' || !isFinalStatus(fault.status)) continue;
    if (call.fn === 'users:deleteSavedSessions') {
      const key = typeof call.args.meet === 'string' ? call.args.meet : RESET_ALL_KEY;
      for (const [id, resetKey] of m.lastReset) {
        if (resetKey === key) excuse(m, id, { kind: 'server', wire: rows.get(id) });
      }
    } else if (call.fn === 'users:putSavedSession' || call.fn === 'users:deleteSavedSession') {
      const id = String(call.args.sessionId);
      excuse(m, id, { kind: 'server', wire: rows.get(id) });
    }
  }
  processLandings(m, h);
}

function wiresOf(h: Harness, sessions: SavedSession[], label: string): Map<string, Wire> {
  const wires = new Map<string, Wire>();
  for (const session of sessions) {
    if (wires.has(session.id)) throw new Error(`${label}: ${session.id} appears twice`);
    wires.set(session.id, wireOf(h.outbox, session));
  }
  return wires;
}

function expectMatchesIntent(label: string, actual: Map<string, Wire>, m: Model): void {
  for (const id of actual.keys()) {
    if (!SESSION_IDS.includes(id)) throw new Error(`${label}: unknown session ${id}`);
  }
  for (const id of SESSION_IDS) {
    const want = m.intended.get(id);
    const got = actual.get(id);
    if (got === want) continue;
    const reason = m.excused.get(id);
    if (reason?.kind === 'any') continue;
    if (reason?.kind === 'server' && got === reason.wire) continue;
    throw new Error(
      `${label}: ${id} is ${got ?? 'absent'}, but the user's last intent is ${want ?? 'absent'}` +
        (reason ? ` (or the refused write's server row ${reason.wire ?? 'absent'})` : ''),
    );
  }
}

type OutboxState = Awaited<ReturnType<OutboxModule['readOutbox']>>;

function expectWellFormed(outbox: OutboxState, m: Model): void {
  const fail = (why: string) => {
    throw new Error(`malformed outbox (${why}): ${JSON.stringify(outbox)}`);
  };
  const { nextRev, device } = outbox;
  if (!Number.isInteger(nextRev) || nextRev < 1) fail('nextRev');
  if (nextRev < m.revFloor) fail(`nextRev went back from ${m.revFloor}`);
  m.revFloor = nextRev;
  if (device !== undefined) {
    if (typeof device !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(device)) fail('device');
    const floor = m.deviceRevFloor.get(device) ?? 0;
    if (nextRev < floor) fail(`nextRev went back from ${floor} under the same install id`);
    m.deviceRevFloor.set(device, nextRev);
  }
  const revs = new Set<number>();
  const checkRev = (rev: number) => {
    if (!Number.isInteger(rev) || rev < 1 || rev >= nextRev) fail(`rev ${rev} outside [1, ${nextRev})`);
    if (revs.has(rev)) fail(`rev ${rev} used twice`);
    revs.add(rev);
  };
  for (const [key, rev] of Object.entries(outbox.resets)) {
    if (key !== RESET_ALL_KEY && !(MEETS as readonly string[]).includes(key)) fail(`reset key ${key}`);
    checkRev(rev);
  }
  for (const [id, entry] of Object.entries(outbox.sessions)) {
    if (!SESSION_IDS.includes(id)) fail(`entry for unknown ${id}`);
    checkRev(entry.rev);
    if (entry.meet !== meetOf(id)) fail(`${id} filed under ${entry.meet}`);
    if (entry.op === 'put' && (entry.session?.id !== id || entry.session.meet !== entry.meet)) fail(`${id} body`);
    if (entry.op !== 'put' && entry.op !== 'delete') fail(`${id} op`);
    for (const key of [RESET_ALL_KEY, entry.meet]) {
      const resetRev = outbox.resets[key];
      if (resetRev !== undefined && entry.rev < resetRev) fail(`${id} older than pending reset ${key}`);
    }
  }
}

async function checkInvariants(m: Model, h: Harness): Promise<void> {
  processLandings(m, h);
  const outbox = await h.outbox.readOutbox(OWNER);
  expectWellFormed(outbox, m);
  const merged = h.outbox.mergeServerSessions(h.server.sessions(OWNER), outbox);
  expectMatchesIntent('reconcile', wiresOf(h, merged, 'reconcile'), m);
  for (const [user, rows] of h.server.accounts) {
    if (user !== OWNER && rows.size > 0) throw new Error(`wrote to ${user}'s account: ${[...rows.keys()].join(', ')}`);
  }
}

type Command = fc.AsyncCommand<Model, Harness>;

const ONLINE = { isConnected: true, isInternetReachable: true, type: 'wifi', details: null } as unknown as NetInfoState;
const OFFLINE = { isConnected: false, isInternetReachable: false, type: 'none', details: null } as unknown as NetInfoState;

function setOnline(h: Harness, online: boolean): void {
  h.online = online;
  setNetInfoState(online ? ONLINE : OFFLINE);
}

function isUnreadableSave(intent: Intent | BurstOp): boolean {
  return intent.kind === 'save' && intent.invalid === true;
}

async function expectMarkRefused(h: Harness, intent: Intent): Promise<void> {
  const refused = await markIntent(h, intent).then(
    () => false,
    () => true,
  );
  if (!refused) throw new Error(`${describeIntent(intent)} was queued, but the outbox cannot read its body back`);
}

class MarkCommand implements Command {
  constructor(readonly intent: Intent) {}
  check = () => true;
  async run(m: Model, h: Harness): Promise<void> {
    if (isUnreadableSave(this.intent)) {
      const before = JSON.stringify(await h.outbox.readOutbox(OWNER));
      await expectMarkRefused(h, this.intent);
      const after = JSON.stringify(await h.outbox.readOutbox(OWNER));
      if (after !== before) throw new Error(`a refused ${this.toString()} changed the outbox: ${before} → ${after}`);
      await checkInvariants(m, h);
      return;
    }
    applyIntent(m, h, this.intent);
    const rev = await markIntent(h, this.intent);
    const outbox = await h.outbox.readOutbox(OWNER);
    const { intent } = this;
    const stored =
      intent.kind === 'reset'
        ? outbox.resets[intent.meet ?? RESET_ALL_KEY]
        : outbox.sessions[intent.id]?.op === (intent.kind === 'save' ? 'put' : 'delete')
          ? outbox.sessions[intent.id]?.rev
          : undefined;
    if (stored !== rev) {
      throw new Error(`${describeIntent(intent)} resolved with rev ${rev}, but the outbox holds ${JSON.stringify(outbox)}`);
    }
    await checkInvariants(m, h);
  }
  toString = () => describeIntent(this.intent);
}

export type TokenHolder = 'owner' | 'other' | 'unreadable';

class FlushCommand implements Command {
  constructor(
    readonly faults: TransportFault[],
    readonly answers: AnswerFault[],
    readonly tokenFaults: TokenFault[],
    readonly holder: TokenHolder,
  ) {}
  check = () => true;
  async run(m: Model, h: Harness): Promise<void> {
    const chaos = installChaosTransport(serverTransport(h, h.online ? this.answers : []), h.online ? this.faults : []);
    try {
      const token = this.holder === 'owner' ? OWNER_TOKEN : this.holder === 'other' ? jwtFor(OTHER_USER) : 'not-a-jwt';
      const result = await settle(h.outbox.flushOutbox(OWNER, chaosGetToken(token, this.tokenFaults)), 'flush');
      processRefusals(m, h, chaos.calls, { seen: 0 });
      const writes = chaos.calls.filter(({ call }) => !isClockCall(call));
      const foreign = writes.filter(({ call }) => call.token !== OWNER_TOKEN);
      const [firstForeign] = foreign;
      if (firstForeign) throw new Error(`sent ${firstForeign.call.fn} with a token that is not the owner's`);
      const sawAuthFailure = writes.some(({ fault }) => fault.kind === 'status' && fault.status === 401);
      if (result.authExpired !== sawAuthFailure) {
        throw new Error(`authExpired ${result.authExpired}, but a 401 was ${sawAuthFailure ? '' : 'not '}answered`);
      }
      const pending = h.outbox.countPendingWrites(await h.outbox.readOutbox(OWNER));
      if (result.remaining !== pending) throw new Error(`flush reported ${result.remaining} remaining, outbox holds ${pending}`);
    } finally {
      chaos.restore();
    }
    await checkInvariants(m, h);
  }
  toString = () =>
    `flush(${JSON.stringify({ faults: this.faults, answers: this.answers, tokens: this.tokenFaults, holder: this.holder })})`;
}

class NetworkCommand implements Command {
  constructor(readonly online: boolean) {}
  check = () => true;
  async run(m: Model, h: Harness): Promise<void> {
    setOnline(h, this.online);
    await checkInvariants(m, h);
  }
  toString = () => (this.online ? 'online' : 'offline');
}

class StorageFaultCommand implements Command {
  constructor(
    readonly plan: StorageFault[],
    readonly inner: Intent | { kind: 'flush' },
  ) {}
  check = () => true;
  async run(m: Model, h: Harness): Promise<void> {
    const before = JSON.stringify(await h.outbox.readOutbox(OWNER));
    const transport = installChaosTransport(serverTransport(h, []), []);
    const storage = installStorageChaos(this.plan);
    let failed = false;
    try {
      if (this.inner.kind === 'flush') {
        await settle(h.outbox.flushOutbox(OWNER, async () => OWNER_TOKEN), 'flush under storage faults');
      } else {
        await markIntent(h, this.inner).catch(() => {
          failed = true;
        });
      }
    } finally {
      storage.restore();
      transport.restore();
    }
    const consumed = new Set(storage.calls.map(({ fault }) => fault.kind));
    if (this.inner.kind !== 'flush') {
      if (failed) {
        const after = JSON.stringify(await h.outbox.readOutbox(OWNER));
        if (after !== before) throw new Error(`a mark that failed changed the outbox: ${before} → ${after}`);
      } else {
        applyIntent(m, h, this.inner);
        if (consumed.has('lose-write')) for (const id of idsCoveredBy(this.inner)) excuse(m, id, { kind: 'any' });
      }
    }
    if (consumed.has('corrupt-read')) {
      for (const id of SESSION_IDS) excuse(m, id, { kind: 'any' });
      for (const landing of h.inFlight) landing.orphaned = true;
      m.revFloor = 0;
    }
    await checkInvariants(m, h);
  }
  toString = () =>
    `storage(${JSON.stringify(this.plan)}, ${this.inner.kind === 'flush' ? 'flush' : describeIntent(this.inner)})`;
}

class RestartCommand implements Command {
  constructor(readonly crash: { applied: boolean } | null) {}
  check = () => true;
  async run(m: Model, h: Harness): Promise<void> {
    if (this.crash && h.online) {
      const { applied } = this.crash;
      let onWire = false;
      let finished = false;
      const chaos = installChaosTransport(async (call) => {
        if (isClockCall(call)) return Date.now();
        if (applied) h.server.apply(call);
        onWire = true;
        return new Promise(() => {});
      }, []);
      try {
        void h.outbox.flushOutbox(OWNER, async () => OWNER_TOKEN).finally(() => {
          finished = true;
        });
        for (let tick = 0; tick < 20 && !onWire && !finished; tick += 1) await flushMicrotasks();
        if (!onWire && !finished) throw new Error('crash flush neither sent nor finished');
      } finally {
        chaos.restore();
      }
    }
    jest.clearAllTimers();
    for (const landing of h.inFlight) setTimeout(() => land(h, landing), LATE_LANDING_MS);
    h.outbox = loadOutbox();
    await checkInvariants(m, h);
  }
  toString = () => (this.crash ? `restart(crash mid-flush, ${this.crash.applied ? 'applied' : 'not applied'})` : 'restart');
}

export type BurstOp = Intent | { kind: 'flush' } | { kind: 'reconcile' };

function describeOp(op: BurstOp): string {
  return op.kind === 'flush' || op.kind === 'reconcile' ? op.kind : describeIntent(op);
}

type StorageMock = Record<'getItem' | 'setItem', jest.Mock>;

function gateStorage(s: fc.Scheduler): { restore: () => void } {
  const mock = AsyncStorage as unknown as StorageMock;
  const originals = (['getItem', 'setItem'] as const).map((method) => {
    const original = mock[method].getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    mock[method].mockImplementation(async (...args: unknown[]) => {
      await s.schedule(Promise.resolve(), `storage ${method}`);
      return original(...args);
    });
    return [method, original] as const;
  });
  return {
    restore: () => {
      for (const [method, original] of originals) mock[method].mockImplementation(original);
    },
  };
}

class BurstCommand implements Command {
  constructor(
    readonly scheduler: fc.Scheduler,
    readonly ops: BurstOp[],
    readonly faults: TransportFault[],
    readonly answers: AnswerFault[],
  ) {}
  check = () => true;
  async run(m: Model, h: Harness): Promise<void> {
    const s = this.scheduler;
    const cursor = { seen: 0 };
    const target = (call: ApiCall) => String(call.args.sessionId ?? call.args.meet ?? 'all');
    const answered: AnswerFault[] = [];
    const landings: Promise<void>[] = [];
    const chaos = installChaosTransport(
      serverTransport(
        h,
        h.online ? this.answers : [],
        (call) => s.schedule(Promise.resolve(), `server ${call.fn} ${target(call)}`),
        answered,
        (landing) => {
          landings.push(s.schedule(Promise.resolve(), 'late landing').then(landing));
        },
      ),
      h.online ? this.faults : [],
    );
    let clock = 0;
    let lastMarkResolved = 0;
    let lastFlushCalled = 0;
    let tail: Promise<unknown> = Promise.resolve();
    const onQueue = <T>(task: () => Promise<T>): Promise<T> => {
      const run = tail.then(task);
      tail = run.catch(() => undefined);
      return run;
    };
    const runOp = async (op: BurstOp): Promise<void> => {
      if (op.kind === 'flush') {
        lastFlushCalled = ++clock;
        await h.outbox.flushOutbox(OWNER, async () => OWNER_TOKEN);
        return;
      }
      if (op.kind === 'reconcile') {
        for (let fetches = 0; fetches < MAX_RECONCILE_FETCHES; fetches += 1) {
          const marker = h.outbox.currentDeliverySeq();
          await s.schedule(Promise.resolve(), 'server users:savedSessions');
          if (!h.online) return;
          const fetched = h.server.sessions(OWNER);
          const merged = await onQueue(async () => {
            const outbox = await h.outbox.readOutbox(OWNER);
            processRefusals(m, h, chaos.calls, cursor);
            if (h.outbox.mustRefetchSince(OWNER, marker)) return false;
            const sessions = h.outbox.mergeServerSessions(fetched, outbox, h.outbox.deliveriesSince(OWNER, marker));
            expectMatchesIntent('reconcile racing a flush', wiresOf(h, sessions, 'reconcile racing a flush'), m);
            return true;
          });
          if (merged) return;
        }
        return;
      }
      await onQueue(async () => {
        processRefusals(m, h, chaos.calls, cursor);
        if (isUnreadableSave(op)) {
          await expectMarkRefused(h, op);
          return;
        }
        applyIntent(m, h, op);
        await markIntent(h, op);
        lastMarkResolved = ++clock;
      });
    };
    const storage = gateStorage(s);
    try {
      const tasks = this.ops.map((op) => s.schedule(Promise.resolve(), `user ${describeOp(op)}`).then(() => runOp(op)));
      await s.waitFor(Promise.all(tasks));
      await s.waitFor(Promise.all(landings));
      processRefusals(m, h, chaos.calls, cursor);
    } finally {
      storage.restore();
      chaos.restore();
    }
    const healthy =
      h.online &&
      chaos.calls.every(({ fault }) => fault.kind === 'pass') &&
      answered.every((answer) => answer.kind === 'answer') &&
      this.ops.filter((op) => op.kind === 'flush').length <= 4;
    if (healthy && lastFlushCalled > lastMarkResolved) {
      const outbox = await h.outbox.readOutbox(OWNER);
      if (h.outbox.countPendingWrites(outbox) > 0) {
        throw new Error(`a flush called after the last mark left it unsent: ${JSON.stringify(outbox)}`);
      }
    }
    await checkInvariants(m, h);
  }
  [fc.cloneMethod](): BurstCommand {
    const scheduler = fc.hasCloneMethod(this.scheduler) ? this.scheduler[fc.cloneMethod]() : this.scheduler;
    return new BurstCommand(scheduler, this.ops, this.faults, this.answers);
  }
  toString = () =>
    `burst(${this.ops.map(describeOp).join(', ')}; ${JSON.stringify({ faults: this.faults, answers: this.answers })}; ${String(this.scheduler)})`;
}

const sessionIdArb = fc.constantFrom(...SESSION_IDS);

const intentArb: fc.Arbitrary<Intent> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc
      .record({ id: sessionIdArb, version: fc.integer({ min: 1, max: 9 }) })
      .map(({ id, version }): Intent => ({ kind: 'save', id, version })),
  },
  {
    weight: 1,
    arbitrary: fc
      .record({ id: sessionIdArb, version: fc.integer({ min: 1, max: 9 }) })
      .map(({ id, version }): Intent => ({ kind: 'save', id, version, invalid: true })),
  },
  { weight: 3, arbitrary: sessionIdArb.map((id): Intent => ({ kind: 'unsave', id })) },
  { weight: 2, arbitrary: fc.constantFrom<ModelMeet | null>(...MEETS, null).map((meet): Intent => ({ kind: 'reset', meet })) },
);

const branchStatusFaultArb: fc.Arbitrary<TransportFault> = fc
  .constantFrom(400, 401, 403, 404, 409, 429, 500, 503)
  .map((status): TransportFault => ({ kind: 'status', status }));

const flushFaultArb = fc.oneof({ weight: 3, arbitrary: transportFaultArb }, { weight: 1, arbitrary: branchStatusFaultArb });
const burstFaultArb = fc.oneof(
  { weight: 3, arbitrary: settlingTransportFaultArb },
  { weight: 1, arbitrary: branchStatusFaultArb },
);

const burstOpArb: fc.Arbitrary<BurstOp> = fc.oneof(
  { weight: 3, arbitrary: intentArb },
  { weight: 3, arbitrary: fc.constant<BurstOp>({ kind: 'flush' }) },
  { weight: 1, arbitrary: fc.constant<BurstOp>({ kind: 'reconcile' }) },
);

const markCommandArb = intentArb.map((intent): Command => new MarkCommand(intent));

const flushCommandArb = fc
  .record({
    faults: fc.array(flushFaultArb, { maxLength: 5 }),
    answers: fc.array(answerFaultArb, { maxLength: 3 }),
    tokens: fc.array(tokenFaultArb, { maxLength: 2 }),
    holder: fc.constantFrom<TokenHolder>('owner', 'owner', 'owner', 'owner', 'other', 'unreadable'),
  })
  .map(({ faults, answers, tokens, holder }): Command => new FlushCommand(faults, answers, tokens, holder));

const burstCommandArb = fc
  .record({
    scheduler: fc.scheduler(),
    ops: fc.array(burstOpArb, { minLength: 2, maxLength: 8 }),
    faults: fc.oneof(fc.constant<TransportFault[]>([]), fc.array(burstFaultArb, { maxLength: 4 })),
    answers: fc.oneof(fc.constant<AnswerFault[]>([]), fc.array(settlingAnswerFaultArb, { maxLength: 3 })),
  })
  .map(({ scheduler, ops, faults, answers }): Command => new BurstCommand(scheduler, ops, faults, answers));

export const outboxCommandArbs: fc.Arbitrary<Command>[] = [
  markCommandArb,
  markCommandArb,
  markCommandArb,
  flushCommandArb,
  flushCommandArb,
  burstCommandArb,
  burstCommandArb,
  fc.boolean().map((online) => new NetworkCommand(online)),
  fc
    .record({
      plan: fc.array(storageFaultArb, { minLength: 1, maxLength: 4 }),
      inner: fc.oneof(intentArb, fc.constant({ kind: 'flush' as const })),
    })
    .map(({ plan, inner }) => new StorageFaultCommand(plan, inner)),
  fc
    .option(fc.record({ applied: fc.boolean() }), { nil: null, freq: 2 })
    .map((crash) => new RestartCommand(crash)),
];

export async function startRun(): Promise<{ m: Model; h: Harness; dispose: () => void }> {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  await AsyncStorage.clear();
  resetServerClockForTests();
  const h: Harness = { server: new FakeServer(), outbox: loadOutbox(), online: true, inFlight: new Set(), landed: [] };
  setOnline(h, true);
  return {
    m: emptyModel(),
    h,
    dispose: () => {
      jest.clearAllTimers();
      jest.useRealTimers();
      setOnline(h, true);
      resetServerClockForTests();
    },
  };
}

export async function converge(m: Model, h: Harness): Promise<void> {
  setOnline(h, true);
  const chaos = installChaosTransport(serverTransport(h, []), []);
  try {
    for (let pass = 0; pass < MAX_CONVERGENCE_FLUSHES; pass += 1) {
      const result = await settle(h.outbox.flushOutbox(OWNER, async () => OWNER_TOKEN), 'convergence flush');
      if (result.remaining === 0) break;
    }
    await jest.advanceTimersByTimeAsync(MAX_LATE_LANDING_MS + SETTLE_STEP_MS);
  } finally {
    chaos.restore();
  }
  processLandings(m, h);
  const outbox = await h.outbox.readOutbox(OWNER);
  if (h.outbox.countPendingWrites(outbox) !== 0) {
    throw new Error(`outbox not empty after ${MAX_CONVERGENCE_FLUSHES} healthy flushes: ${JSON.stringify(outbox)}`);
  }
  expectMatchesIntent('server after convergence', h.server.wires(OWNER), m);
}
