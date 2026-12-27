import * as Effect from 'effect/Effect';

import type { MeetName } from '@/data/types/meet';
import { isSamePlatform } from '@/lib/athletes';
import type { LatestSchedule } from '@/lib/database/latest-schedule';
import { loggedAs } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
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
  readEditTimes: (userId: string) => Effect.Effect<SessionEditTimes, Error>;
  readSchedule: (meet: MeetName) => Effect.Effect<LatestSchedule, Error>;
  saveSession: (session: SavedSession, options: { editedAtMs: number }) => Effect.Effect<boolean, Error>;
  removeSession: (sessionId: string, options: { editedAtMs: number }) => Effect.Effect<boolean, Error>;
}

export type WatchChangeOutcome = 'handled' | 'waiting';

export const watchChangeApplied = Effect.fnUntraced(function* (
  change: WatchChange,
  deps: WatchChangeDeps,
): Effect.fn.Return<WatchChangeOutcome, Error> {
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

  const isDecided = Effect.suspend(() => deps.readEditTimes(userId)).pipe(
    Effect.map((times) => hasEditSince(times, sessionId, meet, change.changed_at_ms)),
  );
  if (yield* isDecided) return 'handled';

  const options = { editedAtMs: change.changed_at_ms };
  if (change.op === 'remove') {
    const removed = yield* deps.removeSession(sessionId, options);
    return removed || (yield* isDecided) ? 'handled' : 'waiting';
  }

  const { schedule, isCurrent } = yield* deps.readSchedule(meet);
  if (schedule.length === 0) return 'waiting';
  const session = sessionFromSchedule(schedule, meet, sessionNumber, platform);
  if (!session) return isCurrent ? 'handled' : 'waiting';
  const saved = yield* deps.saveSession({ ...session, id: sessionId }, options);
  return saved || (yield* isDecided) ? 'handled' : 'waiting';
});

export const watchChangesApplied = Effect.fnUntraced(function* (changes: readonly WatchChange[], deps: WatchChangeDeps) {
  const handled: string[] = [];
  for (const change of changes) {
    const outcome = yield* watchChangeApplied(change, deps).pipe(
      bugsAsFailures,
      Effect.catch(loggedAs('waiting' as const, '[Watch] A change is still waiting', 'warn')),
    );
    if (outcome === 'handled') handled.push(change.id);
  }
  return handled;
});
