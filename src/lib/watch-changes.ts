import type { MeetName } from '@/data/types/meet';
import { isSamePlatform } from '@/lib/athletes';
import type { LatestSchedule } from '@/lib/database/latest-schedule';
import { isRecord } from '@/lib/is-record';
import { sessionFromSchedule } from '@/lib/saved-sessions-list';
import type { SavedSession } from '@/lib/saved-sessions-store';
import { hasEditSince, type SessionEditTimes } from '@/lib/session-edit-times';
import { generateSessionId } from '@/utils/session';
import { WATCH_CHANGE_OPS, type WatchChange } from '@/utils/watchContract';

function parseWatchChange(value: unknown): WatchChange | null {
  if (!isRecord(value)) return null;
  const { id, user_id, meet, session_number, platform, changed_at_ms } = value;
  const op = WATCH_CHANGE_OPS.find((known) => known === value.op);
  if (
    typeof id !== 'string' || id.length === 0 ||
    typeof user_id !== 'string' || user_id.length === 0 ||
    op === undefined ||
    typeof meet !== 'string' || meet.length === 0 ||
    typeof session_number !== 'number' || !Number.isInteger(session_number) || session_number < 1 ||
    typeof platform !== 'string' || platform.length === 0 ||
    typeof changed_at_ms !== 'number' || !Number.isFinite(changed_at_ms)
  ) {
    return null;
  }
  return { id, user_id, op, meet, session_number, platform, changed_at_ms };
}

export function parseWatchChanges(received: unknown): WatchChange[] {
  if (typeof received !== 'string') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(received);
  } catch {
    parsed = null;
  }
  if (!Array.isArray(parsed)) {
    console.warn('[Watch] Ignored changes that are not a list');
    return [];
  }
  return parsed
    .map(parseWatchChange)
    .filter((change): change is WatchChange => change !== null)
    .sort((a, b) => a.changed_at_ms - b.changed_at_ms);
}

export interface WatchChangeDeps {
  userId: string | null;
  savedSessions: readonly SavedSession[];
  readEditTimes: (userId: string) => Promise<SessionEditTimes>;
  readSchedule: (meet: MeetName) => Promise<LatestSchedule>;
  saveSession: (session: SavedSession, options: { editedAtMs: number }) => Promise<boolean>;
  removeSession: (sessionId: string, options: { editedAtMs: number }) => Promise<boolean>;
}

export type WatchChangeOutcome = 'handled' | 'waiting';

export async function applyWatchChange(
  change: WatchChange,
  deps: WatchChangeDeps,
): Promise<WatchChangeOutcome> {
  const { userId } = deps;
  if (userId === null || change.user_id !== userId) return 'handled';

  const { meet, session_number: sessionNumber, platform } = change;
  const sessionId =
    deps.savedSessions.find(
      (session) =>
        session.meet === meet &&
        session.sessionNumber === sessionNumber &&
        isSamePlatform(session.platform, platform),
    )?.id ?? generateSessionId(meet, sessionNumber, platform);

  const isDecided = async () =>
    hasEditSince(await deps.readEditTimes(userId), sessionId, meet, change.changed_at_ms);
  if (await isDecided()) return 'handled';

  const options = { editedAtMs: change.changed_at_ms };
  if (change.op === 'remove') {
    const removed = await deps.removeSession(sessionId, options);
    return removed || (await isDecided()) ? 'handled' : 'waiting';
  }

  const { schedule, isCurrent } = await deps.readSchedule(meet);
  if (schedule.length === 0) return 'waiting';
  const session = sessionFromSchedule(schedule, meet, sessionNumber, platform);
  if (!session) return isCurrent ? 'handled' : 'waiting';
  const saved = await deps.saveSession({ ...session, id: sessionId }, options);
  return saved || (await isDecided()) ? 'handled' : 'waiting';
}

export async function applyWatchChanges(
  changes: readonly WatchChange[],
  deps: WatchChangeDeps,
): Promise<string[]> {
  const handled: string[] = [];
  for (const change of changes) {
    try {
      if ((await applyWatchChange(change, deps)) === 'handled') handled.push(change.id);
    } catch (error) {
      console.warn('[Watch] A change is still waiting', error);
    }
  }
  return handled;
}
