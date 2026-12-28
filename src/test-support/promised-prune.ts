import type { MeetName } from '@/data/types/meet';
import { attempting } from '@/lib/effects';
import { promised } from '@/test-support/promising';
import { expiredSessionIds, type PruneStartedSessionsDeps, startedSessionsPruned } from '@/lib/saved-sessions-prune';
import type { SavedSession } from '@/lib/saved-sessions-store';
import type { Schedule } from '@/types/schedule';

type ReadSchedule = (meet: MeetName) => Promise<Schedule>;

const reading = (readSchedule: ReadSchedule | undefined) => readSchedule && ((meet: MeetName) => attempting(() => readSchedule(meet)));

export const findExpiredSessionIds = (sessions: SavedSession[], now: Date, readSchedule?: ReadSchedule) =>
  promised(expiredSessionIds(sessions, now, reading(readSchedule)));

interface PromisedDeps extends Omit<PruneStartedSessionsDeps, 'readStoredSessions' | 'removeSession' | 'readSchedule'> {
  readStoredSessions: () => Promise<SavedSession[]>;
  removeSession: (sessionId: string) => Promise<boolean>;
  readSchedule?: ReadSchedule;
}

export const pruneStartedSessions = ({ readStoredSessions, removeSession, readSchedule, ...deps }: PromisedDeps) =>
  promised(startedSessionsPruned({
    ...deps,
    readStoredSessions: () => attempting(readStoredSessions),
    removeSession: (sessionId) => attempting(() => removeSession(sessionId)),
    readSchedule: reading(readSchedule),
  }));
