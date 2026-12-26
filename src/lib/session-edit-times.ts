import * as Effect from 'effect/Effect';

import type { MeetName } from '@/data/types/meet';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { isAccountDeleted, onAccountDeleted } from '@/lib/deleted-accounts';
import { storedText } from '@/lib/device-storage';
import { isRecord } from '@/lib/is-record';
import { RESET_ALL_MEETS } from '@/lib/saved-sessions-outbox';
import { sessionDataWritten } from '@/lib/saved-sessions-store';
import { hasWatchBridge } from '@/utils/watchBridge';

export const MAX_SESSION_EDIT_TIMES = 200;

export interface SessionEditTimes {
  sessions: Record<string, number>;
  resets: Record<string, number>;
}

const enqueue = createWriteChain();

type EditTimesUpdate = (times: SessionEditTimes) => SessionEditTimes;

const unstoredUpdates = new Map<string, EditTimesUpdate[]>();
onAccountDeleted((userId) => unstoredUpdates.delete(userId));

export function getSessionEditTimesKey(userId: string): string {
  return `@saved_session_edit_times_${userId}`;
}

function finiteTimes(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]),
    ),
  );
}

function parseEditTimes(raw: string | null): SessionEditTimes {
  if (!raw) return { sessions: {}, resets: {} };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { sessions: {}, resets: {} };
    return { sessions: finiteTimes(parsed.sessions), resets: finiteTimes(parsed.resets) };
  } catch {
    return { sessions: {}, resets: {} };
  }
}

function newest(times: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(times)
      .sort(([, a], [, b]) => b - a)
      .slice(0, MAX_SESSION_EDIT_TIMES),
  );
}

export const sessionEditTimes = (userId: string) =>
  storedText(getSessionEditTimesKey(userId)).pipe(
    Effect.map((raw) => (unstoredUpdates.get(userId) ?? []).reduce((times, update) => update(times), parseEditTimes(raw))),
  );

const updateStored = Effect.fnUntraced(function* (userId: string, update: EditTimesUpdate) {
  if (isAccountDeleted(userId)) return;
  unstoredUpdates.set(userId, [...(unstoredUpdates.get(userId) ?? []), update]);
  const next = yield* sessionEditTimes(userId);
  if (isAccountDeleted(userId)) return;
  const key = getSessionEditTimesKey(userId);
  yield* sessionDataWritten(userId, key, JSON.stringify({ sessions: newest(next.sessions), resets: newest(next.resets) }));
  unstoredUpdates.delete(userId);
});

const editTimesUpdated = (userId: string, update: EditTimesUpdate) =>
  Effect.suspend(() => (hasWatchBridge() ? inTurn(enqueue, updateStored(userId, update)) : Effect.void));

export const sessionEditsRecorded = (userId: string, sessionIds: readonly string[], editedAtMs: number = Date.now()) =>
  editTimesUpdated(userId, ({ sessions, resets }) => ({
    sessions: { ...sessions, ...Object.fromEntries(sessionIds.map((id) => [id, Math.max(sessions[id] ?? 0, editedAtMs)])) },
    resets,
  }));

export const sessionsResetRecorded = (userId: string, meet: MeetName | null, at: number = Date.now()) => {
  const key = meet ?? RESET_ALL_MEETS;
  return editTimesUpdated(userId, ({ sessions, resets }) => ({
    sessions,
    resets: { ...resets, [key]: Math.max(resets[key] ?? 0, at) },
  }));
};

export function hasEditSince(
  times: SessionEditTimes,
  sessionId: string,
  meet: MeetName,
  sinceMs: number,
): boolean {
  const lastEditedAtMs = Math.max(
    times.sessions[sessionId] ?? 0,
    times.resets[meet] ?? 0,
    times.resets[RESET_ALL_MEETS] ?? 0,
  );
  return lastEditedAtMs >= sinceMs;
}
