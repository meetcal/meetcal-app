import AsyncStorage from '@react-native-async-storage/async-storage';

import type { MeetName } from '@/data/types/meet';
import { getSessionEditTimesKey, RESET_ALL_MEETS, withSessionStorage } from '@/lib/saved-sessions-storage';
import { isRecord } from '@/lib/is-record';
import { hasWatchBridge } from '@/utils/watchBridge';

export const MAX_SESSION_EDIT_TIMES = 500;

export interface SessionEditTimes {
  sessions: Record<string, number>;
  resets: Record<string, number>;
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
  return withSessionStorage(userId, async () => parseEditTimes(await AsyncStorage.getItem(getSessionEditTimesKey(userId))));
}

export type SessionEdit = { ids: readonly string[]; editedAtMs?: number } | { reset: MeetName | null };

export async function editedTimesForCommit(userId: string, edit: SessionEdit): Promise<string | undefined> {
  if (!hasWatchBridge()) return undefined;
  const { sessions, resets } = parseEditTimes(await AsyncStorage.getItem(getSessionEditTimesKey(userId)));
  if ('reset' in edit) {
    const key = edit.reset ?? RESET_ALL_MEETS;
    resets[key] = Math.max(resets[key] ?? 0, Date.now());
  } else {
    const time = edit.editedAtMs ?? Date.now();
    for (const id of edit.ids) sessions[id] = Math.max(sessions[id] ?? 0, time);
  }
  return JSON.stringify({ sessions: newest(sessions), resets: newest(resets) });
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
