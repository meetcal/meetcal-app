import AsyncStorage from '@react-native-async-storage/async-storage';

import type { MeetName } from '@/data/types/meet';
import { getSessionEditTimesKey, RESET_ALL_MEETS, withSessionStorage } from '@/lib/saved-sessions-storage';
import { parseEditTimes, type SessionEditTimes } from '@/lib/saved-sessions-codec';
import { hasWatchBridge } from '@/utils/watchBridge';

export const MAX_SESSION_EDIT_TIMES = 500;

export type { SessionEditTimes };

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
