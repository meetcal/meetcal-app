import type { MeetName } from '@/data/types/meet';
import { isRecord } from '@/lib/is-record';

export interface SavedSession {
  id: string;
  meet: MeetName;
  sessionNumber: number;
  platform: string;
  weightClass: string;
  startTime: string;
  weighInTime: string;
  date: string;
  notes?: string;
  athleteNames?: string[];
  athleteName?: string;
}

export function normalizeStoredSession(value: unknown): SavedSession | null {
  if (!isRecord(value)) return null;
  const row = value;
  const text = (field: unknown): string => (typeof field === 'string' ? field : '');

  const sessionNumber =
    typeof row.sessionNumber === 'number'
      ? row.sessionNumber
      : typeof row.sessionNumber === 'string' && row.sessionNumber.trim() !== ''
        ? Number(row.sessionNumber)
        : NaN;
  if (
    typeof row.id !== 'string' || row.id.trim().length === 0 ||
    typeof row.meet !== 'string' || row.meet.trim().length === 0 ||
    !Number.isInteger(sessionNumber) || sessionNumber < 1 ||
    typeof row.platform !== 'string' || row.platform.trim().length === 0
  ) {
    return null;
  }

  const session: SavedSession = {
    id: row.id,
    meet: row.meet,
    sessionNumber,
    platform: row.platform,
    weightClass: text(row.weightClass),
    startTime: text(row.startTime),
    weighInTime: text(row.weighInTime),
    date: text(row.date),
  };
  if (typeof row.notes === 'string') session.notes = row.notes;
  if (typeof row.athleteName === 'string') session.athleteName = row.athleteName;
  if (Array.isArray(row.athleteNames)) {
    session.athleteNames = row.athleteNames.filter(
      (name: unknown): name is string => typeof name === 'string',
    );
  }
  return session;
}

function validCurrentFields(value: unknown): boolean {
  if (!isRecord(value) || typeof value.sessionNumber !== 'number') return false;
  for (const field of ['date', 'startTime', 'weighInTime', 'weightClass', 'notes', 'athleteName']) {
    if (value[field] !== undefined && typeof value[field] !== 'string') return false;
  }
  return value.athleteNames === undefined ||
    (Array.isArray(value.athleteNames) && value.athleteNames.every((name: unknown) => typeof name === 'string'));
}

export function parseStoredSessions(raw: string | null, strict = false): SavedSession[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('Saved sessions: invalid list');
    const sessions: SavedSession[] = [];
    const seen = new Set<string>();
    for (const value of parsed) {
      const session = normalizeStoredSession(value);
      if (strict && (!session || seen.has(session.id) || !validCurrentFields(value))) {
        throw new Error('Saved sessions: invalid session in commit');
      }
      if (!session || seen.has(session.id)) continue;
      seen.add(session.id);
      sessions.push(session);
    }
    return sessions;
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

type PendingSessionOp = 'put' | 'delete';

export interface PendingSessionEntry {
  op: PendingSessionOp;
  rev: number;
  meet: string;
  session?: SavedSession;
}

type InheritedWrites = { device: string; through: number };

export interface SavedSessionsOutbox {
  sessions: Record<string, PendingSessionEntry>;
  resets: Record<string, number>;
  nextRev: number;
  device?: string;
  inherited?: InheritedWrites[];
}

const DEVICE_ID = /^[A-Za-z0-9_-]{8,64}$/;

export function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_ID.test(value);
}

function pendingEntry(id: string, entry: unknown, legacy: boolean): PendingSessionEntry {
  if (!id.trim() || !isRecord(entry)) throw new Error('Saved sessions: invalid queue entry');
  const { op, rev, meet } = entry;
  if ((op !== 'put' && op !== 'delete') || !validRevision(rev, legacy)) {
    throw new Error('Saved sessions: invalid pending operation');
  }
  const body = normalizeStoredSession(entry.session);
  const target = legacy && meet === undefined ? body?.meet : meet;
  if (typeof target !== 'string' || !target.trim()) throw new Error('Saved sessions: missing meet');
  if (op === 'delete' && entry.session === undefined) return { op, rev, meet: target };
  if (op !== 'put' || !body || body.id !== id || body.meet !== target || (!legacy && !validCurrentFields(entry.session))) {
    throw new Error('Saved sessions: invalid pending save');
  }
  return { op, rev, meet: target, session: body };
}

function validRevision(value: unknown, allowZero = false): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= (allowZero ? 0 : 1);
}

function inheritedWrites(value: unknown): InheritedWrites[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Saved sessions: invalid inherited writes');
  return value.map((writes: unknown) => {
    if (!isRecord(writes) || !isDeviceId(writes.device) || !validRevision(writes.through)) {
      throw new Error('Saved sessions: invalid inherited writes');
    }
    return { device: writes.device, through: writes.through };
  });
}

export function parseOutbox(raw: string | null, strict = false): SavedSessionsOutbox {
  if (raw === null) return { sessions: {}, resets: {}, nextRev: 1 };
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !isRecord(parsed.sessions) || !isRecord(parsed.resets)) {
    throw new Error('Saved sessions: invalid outbox');
  }
  const counter = parsed.nextRev;
  if (counter !== undefined && !validRevision(counter)) throw new Error('Saved sessions: invalid revision counter');
  const device = counter !== undefined && isDeviceId(parsed.device) ? parsed.device : undefined;
  if (strict && !device) throw new Error('Saved sessions: missing commit device');
  const sessions: Record<string, PendingSessionEntry> = Object.create(null);
  const resets: Record<string, number> = Object.create(null);
  let maxRev = 0;
  let startsAtZero = false;
  for (const [id, value] of Object.entries(parsed.sessions)) {
    const entry = pendingEntry(id, value, !device);
    sessions[id] = entry;
    maxRev = Math.max(maxRev, entry.rev);
    if (entry.rev === 0) startsAtZero = true;
  }
  for (const [meet, rev] of Object.entries(parsed.resets)) {
    if (!meet.trim() || !validRevision(rev)) throw new Error('Saved sessions: invalid pending reset');
    resets[meet] = rev;
    maxRev = Math.max(maxRev, rev);
  }
  if (startsAtZero) {
    for (const entry of Object.values(sessions)) entry.rev += 1;
    for (const [meet, rev] of Object.entries(resets)) resets[meet] = rev + 1;
    maxRev += 1;
  }
  const nextRev = Math.max(counter ?? 1, maxRev + 1);
  if (!validRevision(nextRev) || (strict && nextRev !== counter)) throw new Error('Saved sessions: inconsistent counter');
  const inherited = inheritedWrites(parsed.inherited);
  return { sessions, resets, nextRev, ...(device ? { device } : {}), ...(inherited.length ? { inherited } : {}) };
}

export interface SessionEditTimes {
  sessions: Record<string, number>;
  resets: Record<string, number>;
}

function finiteTimes(value: unknown, strict: boolean): Record<string, number> {
  const times: Record<string, number> = Object.create(null);
  if (!isRecord(value)) {
    if (strict) throw new Error('Saved sessions: missing edit timestamps');
    return times;
  }
  for (const [key, time] of Object.entries(value)) {
    if (key.trim() && typeof time === 'number' && Number.isFinite(time)) times[key] = time;
    else if (strict) throw new Error('Saved sessions: invalid edit timestamp');
  }
  return times;
}

export function parseEditTimes(raw: string | null, strict = false): SessionEditTimes {
  if (raw === null) return { sessions: {}, resets: {} };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) throw new Error('Saved sessions: invalid edit timestamps');
    return { sessions: finiteTimes(parsed.sessions, strict), resets: finiteTimes(parsed.resets, strict) };
  } catch (error) {
    if (strict) throw error;
    return { sessions: {}, resets: {} };
  }
}
