import AsyncStorage from '@react-native-async-storage/async-storage';

import type { MeetName } from '@/data/types/meet';
import { createWriteChain } from '@/lib/data/write-chain';
import { isAccountDeleted } from '@/lib/deleted-accounts';
import { isRecord } from '@/lib/is-record';
import { RESET_ALL_MEETS } from '@/lib/saved-sessions-outbox';
import { writeSessionData } from '@/lib/saved-sessions-store';
import { hasWatchBridge } from '@/utils/watchBridge';

export const MAX_SESSION_EDIT_TIMES = 500;

export interface SessionEditTimes {
  sessions: Record<string, number>;
  resets: Record<string, number>;
}

const enqueue = createWriteChain();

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

export async function readSessionEditTimes(userId: string): Promise<SessionEditTimes> {
  return parseEditTimes(await AsyncStorage.getItem(getSessionEditTimesKey(userId)));
}

async function updateEditTimes(
  userId: string,
  update: (times: SessionEditTimes) => SessionEditTimes,
): Promise<void> {
  if (!hasWatchBridge()) return;
  await enqueue(async () => {
    const next = update(await readSessionEditTimes(userId));
    if (isAccountDeleted(userId)) return;
    const key = getSessionEditTimesKey(userId);
    await writeSessionData(userId, key, JSON.stringify({ sessions: newest(next.sessions), resets: newest(next.resets) }));
  });
}

export function recordSessionEdits(
  userId: string,
  sessionIds: readonly string[],
  editedAtMs: number = Date.now(),
): Promise<void> {
  return updateEditTimes(userId, ({ sessions, resets }) => ({
    sessions: { ...sessions, ...Object.fromEntries(sessionIds.map((id) => [id, Math.max(sessions[id] ?? 0, editedAtMs)])) },
    resets,
  }));
}

export function recordSessionsReset(userId: string, meet: MeetName | null, at = Date.now()): Promise<void> {
  const key = meet ?? RESET_ALL_MEETS;
  return updateEditTimes(userId, ({ sessions, resets }) => ({
    sessions,
    resets: { ...resets, [key]: Math.max(resets[key] ?? 0, at) },
  }));
}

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
