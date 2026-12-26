import { isDeviceId } from '@/lib/device-id';
import { isRecord } from '@/lib/is-record';
import { type LocalEdit, normalizeStoredSession, parseLocalEdit, type SavedSession } from '@/lib/saved-sessions-store';

type PendingSessionOp = 'put' | 'delete';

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
  lostChanges?: true;
  refusedRev?: number;
}

export interface DisplacedWrite {
  by: number;
  key: string;
  rev: number;
  entry?: PendingSessionEntry;
}

function emptyOutbox(): SavedSessionsOutbox {
  return { sessions: {}, resets: {}, nextRev: 1 };
}

function damagedOutbox(raw: string): SavedSessionsOutbox {
  console.error('Saved sessions outbox: the stored queue is unreadable; its changes are lost', { length: raw.length });
  return { ...emptyOutbox(), lostChanges: true };
}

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

function parseRev(rev: unknown): number | null {
  return typeof rev === 'number' && Number.isInteger(rev) ? rev : null;
}

function readable<T>(stored: Record<string, unknown>, parse: (value: unknown) => T | null, unreadable: string[]): Record<string, T> {
  const read: Record<string, T> = {};
  for (const [key, value] of Object.entries(stored)) {
    const parsed = parse(value);
    if (parsed === null) unreadable.push(key);
    else read[key] = parsed;
  }
  return read;
}

export function parseOutbox(raw: string | null): SavedSessionsOutbox {
  if (!raw) return emptyOutbox();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return damagedOutbox(raw);
    const { sessions: storedSessions = {}, resets: storedResets = {}, displaced: storedDisplaced = [] } = parsed;
    if (!isRecord(storedSessions) || !isRecord(storedResets) || !Array.isArray(storedDisplaced)) return damagedOutbox(raw);
    const unreadable: string[] = [];
    const sessions = readable(storedSessions, parseEntry, unreadable);
    const resets = readable(storedResets, parseRev, unreadable);
    const displaced = Object.values(readable({ ...storedDisplaced }, parseDisplaced, unreadable));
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
    if (unreadable.length > 0) console.error('Saved sessions outbox: some stored changes are unreadable and lost', { unreadable });
    if (parsed.lostChanges === true || unreadable.length > 0) outbox.lostChanges = true;
    if (parsed.displaced !== undefined) outbox.displaced = displaced;
    if (typeof parsed.refusedRev === 'number') outbox.refusedRev = parsed.refusedRev;
    return outbox;
  } catch {
    return damagedOutbox(raw);
  }
}
