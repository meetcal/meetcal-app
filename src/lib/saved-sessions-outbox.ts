import { isRecord } from '@/lib/is-record';
import { createWriteChain } from '@/lib/data/write-chain';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { isAccountDeleted } from '@/lib/deleted-accounts';
import { type LocalEdit, normalizeStoredSession, parseLocalEdit, type SavedSession, sessionDataWritten } from '@/lib/saved-sessions-store';
import { deleteSavedSession, deleteSavedSessions, putSavedSession, type SavedSessionWriteRevision } from '@/lib/api/saved-sessions-api';
import { isDeviceId, newDeviceId } from '@/lib/device-id';
import { promised } from '@/lib/effects';
import { MeetCalApiError, MeetCalApiTimeoutError } from '@/lib/api/meetcal-api';
import { devWarn } from '@/lib/logger';
import { describeTokenClaims, tokenBelongsTo } from '@/lib/token-claims';

export const MAX_SAVED_SESSION_ATHLETE_NAMES = 64;

export const RESET_ALL_MEETS = '*';

const MAX_FLUSH_PASSES = 5;

export type PendingSessionOp = 'put' | 'delete';

export interface PendingSessionEntry {
  op: PendingSessionOp;
  rev: number;
  meet: string;
  session?: SavedSession;
  adopted?: 'unsent' | 'refused';
}

export interface SavedSessionsOutbox {
  sessions: Record<string, PendingSessionEntry>;
  resets: Record<string, number>;
  nextRev: number;
  device?: string;
  local?: LocalEdit;
  marksLocalEdits?: true;
  displaced?: DisplacedWrite[];
  refusedRev?: number;
}

interface DisplacedWrite {
  by: number;
  key: string;
  rev: number;
  entry?: PendingSessionEntry;
}

const MAX_DISPLACED_WRITES = 500;

export interface FlushResult {
  authExpired: boolean;
  delivered: number;
  remaining: number;
  rejected: Set<number>;
  waitingForEdit: boolean;
}

function emptyOutbox(): SavedSessionsOutbox {
  return { sessions: {}, resets: {}, nextRev: 1 };
}

function takeRev(outbox: SavedSessionsOutbox): number {
  const rev = Math.max(outbox.nextRev, Date.now());
  outbox.nextRev = rev + 1;
  return rev;
}

export function getSavedSessionsOutboxKey(userId: string): string {
  return `@saved_sessions_outbox_${userId}`;
}

export function getOutboxSeededKey(userId: string): string {
  return `@saved_sessions_outbox_seeded_${userId}`;
}

const enqueue = createWriteChain();

function parseEntry(entry: unknown): PendingSessionEntry | null {
  if (!isRecord(entry)) return null;
  const { op, rev, meet } = entry;
  if ((op !== 'put' && op !== 'delete') || typeof rev !== 'number' || !Number.isInteger(rev)) return null;
  const body = normalizeStoredSession(entry.session);
  const entryMeet = typeof meet === 'string' ? meet : body?.meet;
  if (!entryMeet || (op === 'put' && !body)) return null;
  const adopted = entry.adopted === 'unsent' || entry.adopted === 'refused' ? entry.adopted : undefined;
  return { op, rev, meet: entryMeet, ...(body ? { session: body } : {}), ...(adopted ? { adopted } : {}) };
}

function parseDisplaced(value: unknown): DisplacedWrite | null {
  if (!isRecord(value) || typeof value.by !== 'number' || typeof value.key !== 'string') return null;
  const entry = parseEntry(value.entry);
  if (value.entry !== undefined && !entry) return null;
  const rev = entry?.rev ?? value.rev;
  if (typeof rev !== 'number' || !Number.isInteger(rev) || rev >= value.by) return null;
  return { by: value.by, key: value.key, rev, ...(entry ? { entry } : {}) };
}

function parseOutbox(raw: string | null): SavedSessionsOutbox {
  if (!raw) return emptyOutbox();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return emptyOutbox();
    const sessions: Record<string, PendingSessionEntry> = {};
    if (isRecord(parsed.sessions)) {
      for (const [id, entry] of Object.entries(parsed.sessions)) {
        const pending = parseEntry(entry);
        if (pending) sessions[id] = pending;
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
    const local = parseLocalEdit(parsed.local);
    const outbox: SavedSessionsOutbox = { sessions, resets, nextRev, ...(device ? { device } : {}), ...(local ? { local } : {}) };
    if (parsed.marksLocalEdits === true) outbox.marksLocalEdits = true;
    if (typeof parsed.refusedRev === 'number') outbox.refusedRev = parsed.refusedRev;
    if (Array.isArray(parsed.displaced)) {
      outbox.displaced = parsed.displaced.map(parseDisplaced).filter((write) => write !== null);
    }
    return outbox;
  } catch {
    return emptyOutbox();
  }
}

function isSendable(entry: PendingSessionEntry): boolean {
  return entry.adopted !== 'refused';
}

export function countPendingWrites(outbox: SavedSessionsOutbox): number {
  return Object.values(outbox.sessions).filter(isSendable).length + Object.keys(outbox.resets).length;
}

export async function readOutbox(userId: string): Promise<SavedSessionsOutbox> {
  return parseOutbox(await AsyncStorage.getItem(getSavedSessionsOutboxKey(userId)));
}

function updateOutbox<T>(
  userId: string,
  mutate: (outbox: SavedSessionsOutbox) => T,
  local?: LocalEdit,
): Promise<T> {
  return enqueue(async () => {
    const outbox = await readOutbox(userId);
    if (local) {
      if (outbox.local || isAccountDeleted(userId)) throw new Error('Saved sessions: local edit unavailable');
      outbox.local = local;
    }
    const result = mutate(outbox);
    outbox.device ??= newDeviceId();
    outbox.marksLocalEdits = true;
    await promised(sessionDataWritten(userId, getSavedSessionsOutboxKey(userId), JSON.stringify(outbox)));
    return result;
  });
}

export async function discardUncommittedRemovals(userId: string, outbox: SavedSessionsOutbox, stored: SavedSession[]): Promise<void> {
  const conflicts = stored.filter(({ id, meet }) => {
    const entry = outbox.sessions[id];
    return entry?.op === 'delete' || isCoveredByReset(meet, entry?.rev, outbox);
  });
  if (!conflicts.length) return;
  await updateOutbox(userId, (current) => {
    for (const { id, meet } of conflicts) {
      const entry = current.sessions[id];
      if (entry?.op === 'delete' && entry.rev === outbox.sessions[id]?.rev) delete current.sessions[id];
      for (const key of [meet, RESET_ALL_MEETS]) {
        const rev = current.resets[key];
        if (rev !== undefined && rev === outbox.resets[key] && (entry?.op !== 'put' || entry.rev < rev)) delete current.resets[key];
      }
    }
  });
}

export function finishLocalEdit(userId: string, nextRev: number): Promise<void> {
  return updateOutbox(userId, (outbox) => {
    if (outbox.nextRev === nextRev) delete outbox.local;
  });
}

function queuePut(outbox: SavedSessionsOutbox, session: SavedSession, adopted?: 'unsent'): number {
  const body = normalizeStoredSession(session);
  if (!body) {
    throw new Error(`Saved sessions outbox: unreadable session body for ${String(session.id)}; not queued`);
  }
  const rev = takeRev(outbox);
  if (outbox.local) displaceEntry(outbox, body.id, rev);
  outbox.sessions[body.id] = { op: 'put', rev, meet: body.meet, session: body, ...(adopted ? { adopted } : {}) };
  return rev;
}

export function markSessionPut(userId: string, session: SavedSession, local?: LocalEdit): Promise<number> {
  return updateOutbox(userId, (outbox) => queuePut(outbox, session), local);
}

export function markSessionBatch(userId: string, sessions: SavedSession[], local: LocalEdit): Promise<number[]> {
  return updateOutbox(userId, (outbox) => sessions.map((session) => queuePut(outbox, session)), local);
}

function displace(outbox: SavedSessionsOutbox, write: DisplacedWrite): void {
  outbox.displaced = [...(outbox.displaced ?? []), write].slice(-MAX_DISPLACED_WRITES);
}

function displaceEntry(outbox: SavedSessionsOutbox, id: string, by: number): void {
  const entry = outbox.sessions[id];
  if (entry) displace(outbox, { by, key: id, rev: entry.rev, entry });
  delete outbox.sessions[id];
}

function settleDisplaced(outbox: SavedSessionsOutbox, rev: number, refused: boolean): void {
  if (refused) outbox.refusedRev = rev;
  const writes = outbox.displaced ?? [];
  const replacedBy = writes.find((write) => write.rev === rev)?.by;
  const replaced = writes.filter((write) => write.by === rev);
  outbox.displaced = writes.filter((write) => write.rev !== rev && write.by !== rev);
  for (const write of replaced) {
    if (!refused) {
      settleDisplaced(outbox, write.rev, false);
      continue;
    }
    const by = replacedBy ?? newerQueuedRev(outbox, write);
    if (by !== undefined) displace(outbox, { ...write, by });
    else if (write.entry) outbox.sessions[write.key] = write.entry;
    else outbox.resets[write.key] = write.rev;
  }
}

function newerQueuedRev(outbox: SavedSessionsOutbox, { key, rev, entry }: DisplacedWrite): number | undefined {
  const queued = entry ? [outbox.sessions[key]?.rev, ...resetRevsFor(entry.meet, outbox)] : resetRevsFor(key, outbox);
  const newer = queued.filter((other): other is number => other !== undefined && other > rev);
  return newer.length > 0 ? Math.min(...newer) : undefined;
}

export function markSessionDelete(userId: string, sessionId: string, meet: string, local?: LocalEdit): Promise<number> {
  return updateOutbox(userId, (outbox) => {
    const rev = takeRev(outbox);
    if (local) displaceEntry(outbox, sessionId, rev);
    outbox.sessions[sessionId] = { op: 'delete', rev, meet };
    return rev;
  }, local);
}

export function markResetPending(userId: string, meet: string | null, local?: LocalEdit): Promise<number> {
  return updateOutbox(userId, (outbox) => {
    const rev = takeRev(outbox);
    for (const [id, entry] of Object.entries(outbox.sessions)) {
      if (meet !== null && entry.meet !== meet) continue;
      if (local) displaceEntry(outbox, id, rev);
      else delete outbox.sessions[id];
    }
    for (const [key, prior] of Object.entries(outbox.resets)) {
      if (meet !== null && key !== meet) continue;
      if (local) displace(outbox, { by: rev, key, rev: prior });
      delete outbox.resets[key];
    }
    outbox.resets[meet ?? RESET_ALL_MEETS] = rev;
    return rev;
  }, local);
}

export function clearSessionPending(userId: string, sessionId: string, rev: number, refused = false): Promise<void> {
  return updateOutbox(userId, (outbox) => {
    if (outbox.sessions[sessionId]?.rev === rev) delete outbox.sessions[sessionId];
    settleDisplaced(outbox, rev, refused);
  });
}

function keepRefusedAdoption(userId: string, rev: number): Promise<void> {
  return updateOutbox(userId, (outbox) => {
    for (const entry of [...Object.values(outbox.sessions), ...(outbox.displaced ?? []).map((write) => write.entry)]) {
      if (entry?.rev === rev) entry.adopted = 'refused';
    }
  });
}

export async function settleWithServerList(userId: string, outbox: SavedSessionsOutbox, serverSessions: SavedSession[]): Promise<void> {
  const listed = serverSessions.map(({ id }) => id).filter((id) => outbox.sessions[id]?.adopted === 'refused');
  if (outbox.refusedRev === undefined && listed.length === 0) return;
  await updateOutbox(userId, (current) => {
    if (current.refusedRev === outbox.refusedRev) delete current.refusedRev;
    for (const id of listed) {
      if (current.sessions[id]?.adopted === 'refused') delete current.sessions[id];
    }
  });
}

function clearResetPending(userId: string, meet: string | null, rev: number, refused: boolean): Promise<void> {
  return updateOutbox(userId, (outbox) => {
    const key = meet ?? RESET_ALL_MEETS;
    if (outbox.resets[key] === rev) delete outbox.resets[key];
    settleDisplaced(outbox, rev, refused);
  });
}

export async function hasSettledPreOutboxSessions(userId: string): Promise<boolean> {
  return (await AsyncStorage.getItem(getOutboxSeededKey(userId))) === '1';
}

export async function identifyPreOutboxSessions(userId: string, stored: SavedSession[]): Promise<void> {
  const key = getOutboxSeededKey(userId);
  if (await AsyncStorage.getItem(key) !== null) return;
  const outbox = await readOutbox(userId);
  const ids = stored.filter(({ id }) => !outbox.sessions[id]).map(({ id }) => id);
  await promised(sessionDataWritten(userId, key, ids.length ? JSON.stringify(ids) : '1'));
}

function identifiedIds(seed: string | null): Set<unknown> | null {
  try {
    const ids: unknown = JSON.parse(seed ?? 'null');
    return Array.isArray(ids) ? new Set<unknown>(ids) : null;
  } catch {
    return null;
  }
}

export async function adoptPreOutboxSessions(
  userId: string,
  serverIsEmpty: boolean,
  localSessions: SavedSession[],
): Promise<number> {
  const seededKey = getOutboxSeededKey(userId);
  const seed = await AsyncStorage.getItem(seededKey);
  if (seed === '1') return 0;
  const eligible = identifiedIds(seed);
  let adopted = 0;
  if (serverIsEmpty && localSessions.length > 0) {
    await updateOutbox(userId, (outbox) => {
      for (const session of mergeServerSessions(localSessions, outbox)) {
        if (eligible && !eligible.has(session.id)) continue;
        const body = normalizeStoredSession(session);
        if (!body || outbox.sessions[body.id]) continue;
        queuePut(outbox, body, 'unsent');
        adopted += 1;
      }
    });
  }
  await promised(sessionDataWritten(userId, seededKey, '1'));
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
    merged.push(entry?.op === 'put' && entry.session && isSendable(entry) ? entry.session : session);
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
    ...Object.entries(outbox.sessions).filter(([, entry]) => isSendable(entry)).map(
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
    result.waitingForEdit = outbox.local !== undefined;
    if (outbox.local || isAccountDeleted(userId)) return 'stopped';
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
    if (!token || isAccountDeleted(userId)) return 'stopped';
    if (!tokenBelongsTo(token, userId)) {
      devWarn('Saved sessions outbox: token is not for the outbox owner; writes stay queued');
      return 'stopped';
    }

    const meet = next.kind === 'reset' ? (next.key === RESET_ALL_MEETS ? null : next.key) : null;
    const clear = (refused = false) =>
      next.kind === 'reset'
        ? clearResetPending(userId, meet, next.rev, refused)
        : clearSessionPending(userId, next.key, next.rev, refused);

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
      if (kind === 'rejected' && next.kind === 'session' && next.entry.adopted) {
        console.error(`Saved sessions outbox: server rejected ${next.key} from before the outbox; keeping it on this device`, error);
        await keepRefusedAdoption(userId, next.rev).catch(() => keepRefusedAdoption(userId, next.rev));
        continue;
      }
      if (kind === 'rejected') {
        console.error(`Saved sessions outbox: server rejected ${next.kind} ${next.key}; dropping`, error);
        await clear(true).catch(() => clear(true));
        result.rejected.add(next.rev);
        recordDelivery(userId, { kind: 'refused', target: next.key });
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

export function isFlushing(userId: string): boolean {
  return inFlight.has(userId);
}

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
      rejected: new Set(),
      waitingForEdit: false,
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
