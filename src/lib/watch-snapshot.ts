import type { MeetName } from '@/data/types/meet';
import type { SavedSession } from '@/lib/saved-sessions-store';
import { savedSessionRows } from '@/utils/savedWidget';
import type { WatchSnapshot } from '@/utils/watchContract';

export type WatchSnapshotContent = Omit<WatchSnapshot, 'sent_at_ms'>;

export function buildWatchSnapshotContent({
  userId,
  selectedMeet,
  timeZone,
  savedSessions,
  handledChangeIds,
}: {
  userId: string | null;
  selectedMeet: MeetName | null;
  timeZone: string | null;
  savedSessions: SavedSession[];
  handledChangeIds: readonly string[];
}): WatchSnapshotContent {
  const shownSessions =
    userId && selectedMeet ? savedSessions.filter((session) => session.meet === selectedMeet) : [];
  return {
    user_id: userId,
    selected_meet: selectedMeet,
    time_zone: timeZone,
    saved_sessions: shownSessions.map(savedSessionRows(timeZone).rowFor),
    handled_changes: [...handledChangeIds],
  };
}
