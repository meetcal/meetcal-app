import { MAX_SAVED_SESSION_ATHLETE_NAMES } from '../../convex/lib/requestLimits';
import { isRecord } from '@/lib/is-record';
import { checkInstall, noteCreatedInstall } from '@/lib/saved-sessions-install';
import {
  getSavedSessionsOutboxKey, persistSessionCommit, RESET_ALL_MEETS, setDamagedChangesAside, withSessionStorage,
} from '@/lib/saved-sessions-storage';
import { editedTimesForCommit, type SessionEdit } from '@/lib/session-edit-times';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { isAccountDeleted } from '@/lib/deleted-accounts';
import {
  isDeviceId, normalizeStoredSession, parseOutbox, type PendingSessionEntry, type SavedSession, type SavedSessionsOutbox,
} from '@/lib/saved-sessions-codec';
import { deleteSavedSession, deleteSavedSessions, putSavedSession, type SavedSessionWriteRevision } from '@/lib/api/saved-sessions-api';
import { MeetCalApiError, MeetCalApiTimeoutError } from '@/lib/api/meetcal-api';
import { devWarn } from '@/lib/logger';


const MAX_IDLE_PASSES = 5;

export interface FlushResult {
  authExpired: boolean;
  delivered: number;
  remaining: number;
  rejected: Map<string, number>;
}

function takeRev(outbox: SavedSessionsOutbox): number {
  const rev = Math.max(outbox.nextRev, Date.now());
  if (!Number.isSafeInteger(rev + 1)) throw new Error('Saved sessions: revision limit reached');
  outbox.nextRev = rev + 1;
  return rev;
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

async function claimInstall(userId: string, outbox: SavedSessionsOutbox): Promise<'ours' | 'unknown'> {
  const { device } = outbox;
  const install = device ? await checkInstall(userId, device) : 'copied';
  if (install !== 'copied') return install;
  const created = newDeviceId();
  noteCreatedInstall(userId, created);
  const claimed = (await checkInstall(userId, created)) === 'ours' ? 'ours' : 'unknown';
  if (device && claimed === 'unknown') return claimed;
  if (device && countPendingWrites(outbox) > 0) {
    outbox.inherited = [...(outbox.inherited ?? []), { device, through: outbox.nextRev - 1 }];
  }
  outbox.device = created;
  return claimed;
}

const inheritedDeviceOf = (outbox: SavedSessionsOutbox, rev: number): string | undefined =>
  outbox.inherited?.find(({ through }) => rev <= through)?.device;

function forgetDeliveredInheritance(outbox: SavedSessionsOutbox): void {
  const oldest = candidatesInRevOrder(outbox)[0]?.rev ?? Infinity;
  const waiting = outbox.inherited?.filter(({ through }) => through >= oldest);
  if (waiting?.length) outbox.inherited = waiting;
  else delete outbox.inherited;
}

export function getOutboxSeededKey(userId: string): string {
  return `@saved_sessions_outbox_seeded_${userId}`;
}

export function countPendingWrites(outbox: SavedSessionsOutbox): number {
  return Object.keys(outbox.sessions).length + Object.keys(outbox.resets).length;
}

async function loadOutbox(userId: string): Promise<SavedSessionsOutbox> {
  return parseOutbox(await AsyncStorage.getItem(getSavedSessionsOutboxKey(userId)));
}

export function readOutbox(userId: string): Promise<SavedSessionsOutbox> {
  return withSessionStorage(userId, () => loadOutbox(userId));
}

type LocalEdit = { next: SavedSession[]; change: SessionEdit };

const activeFlushes = new Map<string, FlushState>();

function updateOutbox<T>(
  userId: string,
  mutate: (outbox: SavedSessionsOutbox) => T,
  edit?: LocalEdit,
  notify = true,
): Promise<T> {
  return withSessionStorage(userId, async () => {
    const outbox = await loadOutbox(userId);
    await claimInstall(userId, outbox);
    const result = mutate(outbox);
    forgetDeliveredInheritance(outbox);
    if (edit) {
      await persistSessionCommit(userId, {
        list: JSON.stringify(edit.next),
        outbox: JSON.stringify(outbox),
        edits: await editedTimesForCommit(userId, edit.change),
      });
    } else if (!isAccountDeleted(userId)) {
      await AsyncStorage.setItem(getSavedSessionsOutboxKey(userId), JSON.stringify(outbox));
    }
    const flushing = activeFlushes.get(userId);
    if (flushing && notify) flushing.version += 1;
    return result;
  });
}

function claimPendingWrites(userId: string): Promise<{ outbox: SavedSessionsOutbox; install: 'ours' | 'unknown' }> {
  return withSessionStorage(userId, async () => {
    const outbox = await loadOutbox(userId);
    if (countPendingWrites(outbox) === 0) return { outbox, install: 'unknown' };
    const { device } = outbox;
    const install = await claimInstall(userId, outbox);
    if (outbox.device === device || isAccountDeleted(userId)) return { outbox, install };
    await AsyncStorage.setItem(getSavedSessionsOutboxKey(userId), JSON.stringify(outbox));
    const stored = await loadOutbox(userId);
    return { outbox: stored, install: stored.device === outbox.device ? install : 'unknown' };
  });
}

function queuePut(outbox: SavedSessionsOutbox, session: SavedSession): number {
  const body = normalizeStoredSession(session);
  if (!body) throw new Error(`Saved sessions outbox: unreadable session body for ${String(session.id)}; not queued`);
  const rev = takeRev(outbox);
  outbox.sessions[body.id] = { op: 'put', rev, meet: body.meet, session: body };
  return rev;
}

export function requeueDamagedChanges(userId: string): Promise<void> {
  return setDamagedChangesAside(userId, (sessions) => {
    const outbox = parseOutbox(null);
    for (const session of sessions) queuePut(outbox, session);
    return JSON.stringify(outbox);
  });
}

export function markSessionPut(userId: string, session: SavedSession, next?: SavedSession[], editedAtMs?: number): Promise<number> {
  return updateOutbox(userId, (outbox) => queuePut(outbox, session),
    next && { next, change: { ids: [session.id], editedAtMs } });
}

export function markSessionBatch<T extends { updatedSession: SavedSession }>(userId: string, saves: T[], next: SavedSession[]) {
  return updateOutbox(userId, (outbox) => saves.map((save) => ({ ...save, rev: queuePut(outbox, save.updatedSession) })),
    { next, change: { ids: saves.map((save) => save.updatedSession.id) } });
}

export function markSessionDelete(
  userId: string, sessionId: string, meet: string, next?: SavedSession[], editedAtMs?: number,
): Promise<number> {
  return updateOutbox(userId, (outbox) => {
    const rev = takeRev(outbox);
    outbox.sessions[sessionId] = { op: 'delete', rev, meet };
    return rev;
  }, next && { next, change: { ids: [sessionId], editedAtMs } });
}

export function markResetPending(userId: string, meet: string | null, next?: SavedSession[]): Promise<number> {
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
  }, next && { next, change: { reset: meet } });
}

function clearPending(userId: string, sent: readonly Candidate[]): Promise<void> {
  return updateOutbox(userId, (outbox) => {
    for (const { kind, key, rev } of sent) {
      if (kind === 'reset') {
        if (outbox.resets[key] === rev) delete outbox.resets[key];
      } else if (outbox.sessions[key]?.rev === rev) {
        delete outbox.sessions[key];
      }
    }
  }, undefined, false);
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
        const body = normalizeStoredSession(session);
        if (!body || outbox.sessions[body.id]) continue;
        if (isCoveredByReset(body.meet, undefined, outbox)) continue;
        queuePut(outbox, body);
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

export type Delivery = DeliveryInput & { seq: number };

type DeliveryInput =
  | { kind: 'put'; id: string; session: SavedSession }
  | { kind: 'delete'; id: string }
  | { kind: 'reset'; meet: string | null }
  | { kind: 'refused'; target: string }
  | { kind: 'superseded' };

const MAX_DELIVERY_LOG = 200;
let deliverySeq = 0;
const deliveryLogs = new Map<string, Delivery[]>();
const droppedThrough = new Map<string, number>();

function recordDelivery(userId: string, delivery: DeliveryInput, ack?: { superseded?: boolean }): void {
  const log = deliveryLogs.get(userId) ?? [];
  deliverySeq += 1;
  const recorded: Delivery = ack?.superseded ? { kind: 'superseded', seq: deliverySeq } : { ...delivery, seq: deliverySeq };
  log.push(recorded);
  if (log.length > MAX_DELIVERY_LOG) {
    const dropped = log.shift();
    if (dropped) droppedThrough.set(userId, dropped.seq);
  }
  deliveryLogs.set(userId, log);
}

export function currentDeliverySeq(): number {
  return deliverySeq;
}

export function deliveriesSince(userId: string, seq: number): Delivery[] {
  return (deliveryLogs.get(userId) ?? []).filter((delivery) => delivery.seq > seq);
}

export function mustRefetchSince(userId: string, seq: number): boolean {
  return (droppedThrough.get(userId) ?? 0) > seq || deliveriesSince(userId, seq).some((delivery) => delivery.kind === 'refused' || delivery.kind === 'superseded');
}

function applyDeliveries(serverSessions: SavedSession[], deliveries: Delivery[]): SavedSession[] {
  let rows = serverSessions;
  for (const delivery of deliveries) {
    if (delivery.kind === 'refused' || delivery.kind === 'superseded') continue;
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
) {
  try {
    return await deleteSavedSession(token, sessionId, revision);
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

type SendOutcome = 'acked' | 'retry' | 'stopped';

async function sendCandidate(
  userId: string, token: string, next: Candidate, revision: SavedSessionWriteRevision, result: FlushResult,
): Promise<SendOutcome> {
  try {
    if (next.kind === 'reset') {
      const meet = next.key === RESET_ALL_MEETS ? null : next.key;
      const ack = await deleteSavedSessions(token, meet ?? undefined, revision);
      recordDelivery(userId, { kind: 'reset', meet }, ack);
    } else if (next.entry.op === 'delete') {
      const ack = await deletePendingSession(token, next.key, revision);
      recordDelivery(userId, { kind: 'delete', id: next.key }, ack);
    } else {
      const body = next.entry.session;
      if (!body) throw new Error('Saved sessions outbox: a queued save has no session body');
      const ack = await putSavedSession(token, next.key, toSavedSessionBody(body), revision);
      recordDelivery(userId, { kind: 'put', id: next.key, session: body }, ack);
    }
    result.delivered += 1;
    return 'acked';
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
      return 'acked';
    }
    devWarn(`Saved sessions outbox: ${next.kind} ${next.key} still pending`, error);
    return isConnectivityFailure(error) ? 'stopped' : 'retry';
  }
}

function isCoveredByEarlierReset(next: Extract<Candidate, { kind: 'session' }>, outbox: SavedSessionsOutbox): boolean {
  return resetRevsFor(next.entry.meet, outbox).some((rev) => rev < next.rev);
}

async function confirmBatch(userId: string, outbox: SavedSessionsOutbox, sent: Candidate[]): Promise<boolean> {
  await clearPending(userId, sent);
  const cleared = await readOutbox(userId);
  for (const item of sent) {
    if (item.kind !== 'reset') continue;
    if (cleared.resets[item.key] === item.rev) return false;
    delete outbox.resets[item.key];
  }
  sent.length = 0;
  return true;
}

async function runPass(
  userId: string,
  getToken: () => Promise<string | null>,
  result: FlushResult,
  flush: FlushState,
): Promise<'done' | 'stopped'> {
  const version = flush.version;
  const { outbox, install } = await claimPendingWrites(userId);
  if (countPendingWrites(outbox) === 0) return 'done';
  const { device } = outbox;
  if (!device) return 'stopped';
  const sent: Candidate[] = [];
  let outcome: 'done' | 'stopped' = 'done';
  const candidates = candidatesInRevOrder(outbox);
  const ackThrough = Math.max(0, (candidates[0]?.rev ?? 0) - 1);
  for (const next of candidates) {
    if (next.kind === 'session' && isCoveredByEarlierReset(next, outbox)) {
      if (sent.length > 0 && !(await confirmBatch(userId, outbox, sent))) return 'stopped';
      if (isCoveredByEarlierReset(next, outbox)) continue;
    }
    const token = await getToken().catch((error: unknown) => {
      console.error('Saved sessions outbox: Clerk getToken() failed; writes stay queued', error);
      return null;
    });
    if (!token || !tokenBelongsTo(token, userId) || isAccountDeleted(userId)) {
      outcome = 'stopped';
      break;
    }
    if (version !== flush.version) {
      flush.rerun = true;
      break;
    }
    const inheritedFrom = inheritedDeviceOf(outbox, next.rev);
    const revision = inheritedFrom
      ? { device: inheritedFrom, rev: next.rev }
      : { device, rev: next.rev, ...(install === 'ours' && { ackThrough }) };
    const sentState = await sendCandidate(userId, token, next, revision, result);
    if (sentState === 'stopped' || (sentState === 'retry' && next.kind === 'reset' && next.key === RESET_ALL_MEETS)) {
      outcome = 'stopped';
      break;
    }
    if (sentState === 'acked') sent.push(next);
  }
  if (sent.length > 0) await clearPending(userId, sent);
  return outcome;
}

class FlushState {
  version = 0;
  rerun = false;
  readonly promise: Promise<FlushResult>;

  constructor(run: (state: FlushState) => Promise<FlushResult>) {
    this.promise = run(this);
  }
}

export function flushOutbox(
  userId: string,
  getToken: () => Promise<string | null>,
): Promise<FlushResult> {
  const running = activeFlushes.get(userId);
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
      let idlePasses = 0;
      let outcome: 'done' | 'stopped';
      do {
        flush.rerun = false;
        const { delivered } = result;
        const { version } = flush;
        outcome = await runPass(userId, getToken, result, flush);
        idlePasses = result.delivered > delivered || flush.version !== version ? 0 : idlePasses + 1;
        result.remaining = countPendingWrites(await readOutbox(userId));
      } while (outcome === 'done' && flush.rerun && idlePasses < MAX_IDLE_PASSES);
      return result;
    } catch (error) {
      console.error('Saved sessions outbox: storage unavailable; writes stay queued', error);
      result.remaining = Math.max(result.remaining, 1);
      return result;
    } finally {
      activeFlushes.delete(userId);
    }
  });
  activeFlushes.set(userId, state);
  return state.promise;
}
