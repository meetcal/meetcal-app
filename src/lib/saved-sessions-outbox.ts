import { isRecord } from '@/lib/is-record';
import { createWriteChain } from '@/lib/data/write-chain';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { isAccountDeleted } from '@/lib/deleted-accounts';
import { normalizeStoredSession, type SavedSession } from '@/lib/saved-sessions-store';
import { deleteSavedSession, deleteSavedSessions, putSavedSession, type SavedSessionWriteRevision } from '@/lib/api/saved-sessions-api';
import { MeetCalApiError, MeetCalApiTimeoutError } from '@/lib/api/meetcal-api';
import { devWarn } from '@/lib/logger';

export const MAX_SAVED_SESSION_ATHLETE_NAMES = 64;

export const RESET_ALL_MEETS = '*';

const MAX_FLUSH_PASSES = 5;

export type PendingSessionOp = 'put' | 'delete';

export interface PendingSessionEntry {
  op: PendingSessionOp;
  rev: number;
  meet: string;
  session?: SavedSession;
}

export interface SavedSessionsOutbox {
  sessions: Record<string, PendingSessionEntry>;
  resets: Record<string, number>;
  nextRev: number;
  device?: string;
}

export interface FlushResult {
  authExpired: boolean;
  delivered: number;
  remaining: number;
  rejected: Map<string, number>;
}

function emptyOutbox(): SavedSessionsOutbox {
  return { sessions: {}, resets: {}, nextRev: 1 };
}

function takeRev(outbox: SavedSessionsOutbox): number {
  const rev = Math.max(outbox.nextRev, Date.now());
  outbox.nextRev = rev + 1;
  return rev;
}

const DEVICE_ID = /^[A-Za-z0-9_-]{8,64}$/;

function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_ID.test(value);
}

export function newDeviceId(): string {
  try {
    const id: unknown = Crypto.randomUUID();
    if (isDeviceId(id)) return id;
  } catch {
  }
  let id = '';
  for (let i = 0; i < 4; i += 1) {
    id += Math.floor(Math.random() * 0x1_0000_0000)
      .toString(16)
      .padStart(8, '0');
  }
  return id;
}

export function getSavedSessionsOutboxKey(userId: string): string {
  return `@saved_sessions_outbox_${userId}`;
}

export function getOutboxSeededKey(userId: string): string {
  return `@saved_sessions_outbox_seeded_${userId}`;
}

const enqueue = createWriteChain();

function parseSessionBody(value: unknown): SavedSession | undefined {
  return normalizeStoredSession(value) ?? undefined;
}

function parseOutbox(raw: string | null): SavedSessionsOutbox {
  if (!raw) return emptyOutbox();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return emptyOutbox();
    const sessions: Record<string, PendingSessionEntry> = {};
    if (isRecord(parsed.sessions)) {
      for (const [id, entry] of Object.entries(parsed.sessions)) {
        if (!isRecord(entry)) continue;
        const { op, rev, meet } = entry;
        if ((op !== 'put' && op !== 'delete') || typeof rev !== 'number' || !Number.isInteger(rev)) {
          continue;
        }
        const body = parseSessionBody(entry.session);
        const entryMeet = typeof meet === 'string' ? meet : body?.meet;
        if (!entryMeet || (op === 'put' && !body)) continue;
        sessions[id] = { op, rev, meet: entryMeet, ...(body ? { session: body } : {}) };
      }
    }
    const resets: Record<string, number> = {};
    if (isRecord(parsed.resets)) {
      for (const [meet, rev] of Object.entries(parsed.resets)) {
        if (typeof rev === 'number' && Number.isInteger(rev)) resets[meet] = rev;
      }
    }
    const maxRev = Math.max(
      0,
      ...Object.values(sessions).map((entry) => entry.rev),
      ...Object.values(resets),
    );
    const storedNextRev =
      typeof parsed.nextRev === 'number' && Number.isInteger(parsed.nextRev) ? parsed.nextRev : null;
    const hasCounter = storedNextRev !== null;
    const nextRev = storedNextRev !== null ? Math.max(storedNextRev, maxRev + 1) : maxRev + 1;
    const device = hasCounter && isDeviceId(parsed.device) ? parsed.device : undefined;
    return { sessions, resets, nextRev, ...(device ? { device } : {}) };
  } catch {
    return emptyOutbox();
  }
}

export function countPendingWrites(outbox: SavedSessionsOutbox): number {
  return Object.keys(outbox.sessions).length + Object.keys(outbox.resets).length;
}

export async function readOutbox(userId: string): Promise<SavedSessionsOutbox> {
  return parseOutbox(await AsyncStorage.getItem(getSavedSessionsOutboxKey(userId)));
}

async function writeOutbox(userId: string, outbox: SavedSessionsOutbox): Promise<void> {
  if (isAccountDeleted(userId)) return;
  await AsyncStorage.setItem(getSavedSessionsOutboxKey(userId), JSON.stringify(outbox));
}

function updateOutbox<T>(
  userId: string,
  mutate: (outbox: SavedSessionsOutbox) => T,
): Promise<T> {
  return enqueue(async () => {
    const outbox = await readOutbox(userId);
    const result = mutate(outbox);
    outbox.device ??= newDeviceId();
    await writeOutbox(userId, outbox);
    return result;
  });
}

export function markSessionPut(userId: string, session: SavedSession): Promise<number> {
  const body = parseSessionBody(session);
  if (!body) {
    return Promise.reject(new Error(`Saved sessions outbox: unreadable session body for ${String(session.id)}; not queued`));
  }
  return updateOutbox(userId, (outbox) => {
    const rev = takeRev(outbox);
    outbox.sessions[body.id] = { op: 'put', rev, meet: body.meet, session: body };
    return rev;
  });
}

export function markSessionDelete(userId: string, sessionId: string, meet: string): Promise<number> {
  return updateOutbox(userId, (outbox) => {
    const rev = takeRev(outbox);
    outbox.sessions[sessionId] = { op: 'delete', rev, meet };
    return rev;
  });
}

export function markResetPending(userId: string, meet: string | null): Promise<number> {
  return updateOutbox(userId, (outbox) => {
    const rev = takeRev(outbox);
    if (meet === null) {
      outbox.sessions = {};
      outbox.resets = { [RESET_ALL_MEETS]: rev };
      return rev;
    }
    for (const [id, entry] of Object.entries(outbox.sessions)) {
      if (entry.meet === meet) delete outbox.sessions[id];
    }
    outbox.resets[meet] = rev;
    return rev;
  });
}

export function clearSessionPending(userId: string, sessionId: string, rev: number): Promise<void> {
  return updateOutbox(userId, (outbox) => {
    if (outbox.sessions[sessionId]?.rev === rev) {
      delete outbox.sessions[sessionId];
    }
  });
}

function clearResetPending(userId: string, meet: string | null, rev: number): Promise<void> {
  return updateOutbox(userId, (outbox) => {
    const key = meet ?? RESET_ALL_MEETS;
    if (outbox.resets[key] === rev) {
      delete outbox.resets[key];
    }
  });
}

export async function adoptPreOutboxSessions(
  userId: string,
  serverIsEmpty: boolean,
  localSessions: SavedSession[],
): Promise<number> {
  const seededKey = getOutboxSeededKey(userId);
  if ((await AsyncStorage.getItem(seededKey)) === '1') return 0;
  let adopted = 0;
  if (serverIsEmpty && localSessions.length > 0) {
    await updateOutbox(userId, (outbox) => {
      for (const session of localSessions) {
        const body = parseSessionBody(session);
        if (!body || outbox.sessions[body.id]) continue;
        const rev = takeRev(outbox);
        outbox.sessions[body.id] = { op: 'put', rev, meet: body.meet, session: body };
        adopted += 1;
      }
    });
  }
  if (!isAccountDeleted(userId)) await AsyncStorage.setItem(seededKey, '1');
  return adopted;
}

export function capAthleteNames(names: string[] | undefined): string[] | undefined {
  if (!names) return undefined;
  if (names.length <= MAX_SAVED_SESSION_ATHLETE_NAMES) return names;
  devWarn(
    `Saved sessions: athlete_names capped at ${MAX_SAVED_SESSION_ATHLETE_NAMES} (had ${names.length})`,
  );
  return names.slice(0, MAX_SAVED_SESSION_ATHLETE_NAMES);
}

export function toSavedSessionBody(session: SavedSession): Parameters<typeof putSavedSession>[2] {
  return {
    meet: session.meet,
    session_number: session.sessionNumber,
    platform: session.platform,
    weight_class: session.weightClass,
    start_time: session.startTime,
    date: session.date,
    notes: session.notes,
    athlete_names: capAthleteNames(session.athleteNames),
  };
}

export type Delivery =
  | { seq: number; kind: 'put'; id: string; session: SavedSession }
  | { seq: number; kind: 'delete'; id: string }
  | { seq: number; kind: 'reset'; meet: string | null }
  | { seq: number; kind: 'refused'; target: string };

type DeliveryInput =
  | { kind: 'put'; id: string; session: SavedSession }
  | { kind: 'delete'; id: string }
  | { kind: 'reset'; meet: string | null }
  | { kind: 'refused'; target: string };

const MAX_DELIVERY_LOG = 200;
let deliverySeq = 0;
const deliveryLogs = new Map<string, Delivery[]>();

function recordDelivery(userId: string, delivery: DeliveryInput): void {
  const log = deliveryLogs.get(userId) ?? [];
  deliverySeq += 1;
  const recorded: Delivery = { ...delivery, seq: deliverySeq };
  log.push(recorded);
  if (log.length > MAX_DELIVERY_LOG) log.splice(0, log.length - MAX_DELIVERY_LOG);
  deliveryLogs.set(userId, log);
}

export function currentDeliverySeq(): number {
  return deliverySeq;
}

export function deliveriesSince(userId: string, seq: number): Delivery[] {
  return (deliveryLogs.get(userId) ?? []).filter((delivery) => delivery.seq > seq);
}

export function refusedSince(userId: string, seq: number): boolean {
  return deliveriesSince(userId, seq).some((delivery) => delivery.kind === 'refused');
}

function applyDeliveries(serverSessions: SavedSession[], deliveries: Delivery[]): SavedSession[] {
  let rows = serverSessions;
  for (const delivery of deliveries) {
    if (delivery.kind === 'refused') continue;
    if (delivery.kind === 'reset') {
      rows = delivery.meet === null ? [] : rows.filter((row) => row.meet !== delivery.meet);
    } else if (delivery.kind === 'delete') {
      rows = rows.filter((row) => row.id !== delivery.id);
    } else {
      const index = rows.findIndex((row) => row.id === delivery.id);
      rows =
        index >= 0
          ? rows.map((row, i) => (i === index ? delivery.session : row))
          : [...rows, delivery.session];
    }
  }
  return rows;
}

function resetRevsFor(meet: string, outbox: SavedSessionsOutbox): number[] {
  const revs: number[] = [];
  const all = outbox.resets[RESET_ALL_MEETS];
  if (all !== undefined) revs.push(all);
  const own = outbox.resets[meet];
  if (own !== undefined) revs.push(own);
  return revs;
}

function isCoveredByReset(meet: string, rev: number | undefined, outbox: SavedSessionsOutbox): boolean {
  return resetRevsFor(meet, outbox).some((resetRev) => rev === undefined || rev < resetRev);
}

export function mergeServerSessions(
  serverSessions: SavedSession[],
  outbox: SavedSessionsOutbox,
  deliveredDuringFetch: Delivery[] = [],
): SavedSession[] {
  const base = applyDeliveries(serverSessions, deliveredDuringFetch);
  const merged: SavedSession[] = [];
  const seen = new Set<string>();
  for (const session of base) {
    if (seen.has(session.id)) continue;
    const entry = outbox.sessions[session.id];
    if (entry?.op === 'delete') continue;
    if (isCoveredByReset(session.meet, entry?.rev, outbox)) continue;
    seen.add(session.id);
    merged.push(entry?.op === 'put' && entry.session ? entry.session : session);
  }
  const pendingPuts = Object.entries(outbox.sessions)
    .filter(([id, entry]) => entry.op === 'put' && entry.session && !seen.has(id))
    .sort(([, a], [, b]) => a.rev - b.rev);
  for (const [, entry] of pendingPuts) {
    if (!entry.session || isCoveredByReset(entry.meet, entry.rev, outbox)) continue;
    merged.push(entry.session);
  }
  return merged;
}

export type SyncErrorKind = 'auth' | 'rejected' | 'retry';

export function classifySyncError(error: unknown): SyncErrorKind {
  if (!(error instanceof MeetCalApiError)) return 'retry';
  if (error.status === 401) return 'auth';
  if (error.status === 429) return 'retry';
  return error.status >= 400 && error.status < 500 ? 'rejected' : 'retry';
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64Url(input: string): string | null {
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of base64) {
    const index = BASE64_ALPHABET.indexOf(char);
    if (index < 0) return null;
    value = (value << 6) | index;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  try {
    return decodeURIComponent(bytes.map((b) => `%${b.toString(16).padStart(2, '0')}`).join(''));
  } catch {
    return null;
  }
}

export function tokenBelongsTo(token: string, userId: string): boolean {
  const payload = token.split('.')[1];
  if (!payload) return false;
  const json = decodeBase64Url(payload);
  if (!json) return false;
  try {
    const claims: unknown = JSON.parse(json);
    return isRecord(claims) && claims.sub === userId;
  } catch {
    return false;
  }
}

export function describeTokenClaims(
  token: string,
  nowMs: number = Date.now(),
): { iss: unknown; azp: unknown; aud: unknown; expiresInSeconds: number | null } | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  const json = decodeBase64Url(payload);
  if (!json) return null;
  try {
    const claims: unknown = JSON.parse(json);
    if (!isRecord(claims)) return null;
    return {
      iss: claims.iss,
      azp: claims.azp,
      aud: claims.aud,
      expiresInSeconds:
        typeof claims.exp === 'number' ? Math.round(claims.exp - nowMs / 1000) : null,
    };
  } catch {
    return null;
  }
}

function isConnectivityFailure(error: unknown): boolean {
  return error instanceof MeetCalApiTimeoutError || !(error instanceof MeetCalApiError);
}

async function deletePendingSession(
  token: string,
  sessionId: string,
  revision?: SavedSessionWriteRevision,
): Promise<void> {
  try {
    await deleteSavedSession(token, sessionId, revision);
  } catch (error) {
    if (!(error instanceof MeetCalApiError && error.status === 404)) throw error;
  }
}

type Candidate =
  | { kind: 'reset'; key: string; rev: number }
  | { kind: 'session'; key: string; rev: number; entry: PendingSessionEntry };

function candidatesInRevOrder(outbox: SavedSessionsOutbox): Candidate[] {
  const candidates: Candidate[] = [
    ...Object.entries(outbox.resets).map(
      ([key, rev]): Candidate => ({ kind: 'reset', key, rev }),
    ),
    ...Object.entries(outbox.sessions).map(
      ([key, entry]): Candidate => ({ kind: 'session', key, rev: entry.rev, entry }),
    ),
  ];
  return candidates.sort((a, b) => a.rev - b.rev);
}

async function runPass(
  userId: string,
  getToken: () => Promise<string | null>,
  result: FlushResult,
): Promise<'done' | 'stopped'> {
  const attempted = new Set<string>();
  let holdAll = false;
  let assignedDevice = false;

  for (;;) {
    const outbox = await readOutbox(userId);
    const next = candidatesInRevOrder(outbox).find((candidate) => {
      if (attempted.has(`${candidate.kind}:${candidate.key}:${candidate.rev}`)) return false;
      if (holdAll) return false;
      if (candidate.kind === 'session') {
        return !resetRevsFor(candidate.entry.meet, outbox).some((rev) => rev < candidate.rev);
      }
      return true;
    });
    if (!next) return 'done';
    if (!outbox.device) {
      if (assignedDevice) return 'stopped';
      assignedDevice = true;
      await updateOutbox(userId, () => undefined);
      continue;
    }
    attempted.add(`${next.kind}:${next.key}:${next.rev}`);
    const revision: SavedSessionWriteRevision | undefined =
      Number.isSafeInteger(next.rev) && next.rev >= 1 ? { device: outbox.device, rev: next.rev } : undefined;

    let token: string | null = null;
    try {
      token = await getToken();
    } catch (error) {
      console.error('Saved sessions outbox: Clerk getToken() failed; writes stay queued', error);
    }
    if (!token) return 'stopped';
    if (!tokenBelongsTo(token, userId)) {
      devWarn('Saved sessions outbox: token is not for the outbox owner; writes stay queued');
      return 'stopped';
    }

    const meet = next.kind === 'reset' ? (next.key === RESET_ALL_MEETS ? null : next.key) : null;
    const clear = () =>
      next.kind === 'reset'
        ? clearResetPending(userId, meet, next.rev)
        : clearSessionPending(userId, next.key, next.rev);

    try {
      if (next.kind === 'reset') {
        await deleteSavedSessions(token, meet ?? undefined, revision);
        recordDelivery(userId, { kind: 'reset', meet });
      } else if (next.entry.op === 'delete') {
        await deletePendingSession(token, next.key, revision);
        recordDelivery(userId, { kind: 'delete', id: next.key });
      } else {
        const body = next.entry.session;
        if (!body) throw new Error('Saved sessions outbox: a queued save has no session body');
        await putSavedSession(token, next.key, toSavedSessionBody(body), revision);
        recordDelivery(userId, { kind: 'put', id: next.key, session: body });
      }
      await clear();
      result.delivered += 1;
    } catch (error) {
      const kind = classifySyncError(error);
      if (kind === 'auth') {
        devWarn(
          `Saved sessions outbox: API rejected the sign-in token (401) on ${next.kind} ${next.key}; writes stay queued`,
          describeTokenClaims(token),
        );
        result.authExpired = true;
        return 'stopped';
      }
      if (kind === 'rejected') {
        console.error(`Saved sessions outbox: server rejected ${next.kind} ${next.key}; dropping`, error);
        if (next.kind === 'session') result.rejected.set(next.key, next.rev);
        recordDelivery(userId, { kind: 'refused', target: next.key });
        await clear();
        continue;
      }
      devWarn(`Saved sessions outbox: ${next.kind} ${next.key} still pending`, error);
      if (isConnectivityFailure(error)) return 'stopped';
      if (next.kind === 'reset' && meet === null) holdAll = true;
    }
  }
}

class FlushState {
  rerun = false;
  readonly promise: Promise<FlushResult>;

  constructor(run: (state: FlushState) => Promise<FlushResult>) {
    this.promise = run(this);
  }
}

const inFlight = new Map<string, FlushState>();

export function flushOutbox(
  userId: string,
  getToken: () => Promise<string | null>,
): Promise<FlushResult> {
  const running = inFlight.get(userId);
  if (running) {
    running.rerun = true;
    return running.promise;
  }

  const state = new FlushState(async (flush) => {
    const result: FlushResult = {
      authExpired: false,
      delivered: 0,
      remaining: 0,
      rejected: new Map(),
    };
    try {
      let passes = 0;
      let outcome: 'done' | 'stopped';
      do {
        flush.rerun = false;
        passes += 1;
        outcome = await runPass(userId, getToken, result);
        result.remaining = countPendingWrites(await readOutbox(userId));
      } while (outcome === 'done' && flush.rerun && passes < MAX_FLUSH_PASSES);
      return result;
    } catch (error) {
      console.error('Saved sessions outbox: storage unavailable; writes stay queued', error);
      result.remaining = Math.max(result.remaining, 1);
      return result;
    } finally {
      inFlight.delete(userId);
    }
  });
  inFlight.set(userId, state);
  return state.promise;
}
