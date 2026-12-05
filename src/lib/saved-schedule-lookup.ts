import { isMeetName, type MeetName } from '@/data/types/meet';
import type { SavedSession } from '@/lib/saved-sessions-store';
import type { SessionScheduleLookup } from '@/types/saved';
import type { Schedule } from '@/types/schedule';
import { platformSessionTimes } from '@/lib/schedule-lookup';
import { makeLookupKey } from '@/utils/session';

export type SessionLookupByMeet = Map<MeetName, Map<string, SessionScheduleLookup>>;

export function savedScheduleMeet(
  savedSessions: readonly { meet?: string | null }[],
  selectedMeet: MeetName | null,
  allowedMeetNames: ReadonlySet<string>,
): MeetName | null {
  if (!selectedMeet || !isMeetName(selectedMeet, allowedMeetNames)) return null;
  return savedSessions.some((session) => session.meet === selectedMeet)
    ? selectedMeet
    : null;
}

export function buildSessionScheduleLookup(
  schedule: Schedule,
): Map<string, SessionScheduleLookup> {
  const lookup = new Map<string, SessionScheduleLookup>();
  for (const day of schedule) {
    for (const session of day.sessions) {
      for (const platformInfo of session.platforms) {
        const { startTime, weighInTime } = platformSessionTimes(session, platformInfo);
        lookup.set(makeLookupKey(session.number, platformInfo.platform), {
          displayDate: day.date,
          fullDate: day.fullDate,
          startTime,
          weighInTime,
          weightClass: platformInfo.weightClass,
        });
      }
    }
  }
  return lookup;
}

export function withScheduleTimes<T extends SavedSession>(
  session: T,
  lookup: ReadonlyMap<string, SessionScheduleLookup> | null | undefined,
): T {
  const row = lookup?.get(makeLookupKey(session.sessionNumber, session.platform));
  if (!row || !row.startTime || !row.fullDate) return session;
  const weighInTime = row.weighInTime || session.weighInTime;
  if (
    row.startTime === session.startTime &&
    row.fullDate === session.date &&
    weighInTime === session.weighInTime
  ) {
    return session;
  }
  return { ...session, startTime: row.startTime, date: row.fullDate, weighInTime };
}

export function applyScheduleTimes(
  sessions: SavedSession[],
  meet: MeetName,
  lookup: ReadonlyMap<string, SessionScheduleLookup>,
): SavedSession[] {
  let changed = false;
  const next = sessions.map((session) => {
    if (session.meet !== meet) return session;
    const timed = withScheduleTimes(session, lookup);
    if (timed !== session) changed = true;
    return timed;
  });
  return changed ? next : sessions;
}
