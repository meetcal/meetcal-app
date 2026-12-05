import type { LiftResult } from '@/data/types/athletes';
import { isMeetName, type MeetName } from '@/data/types/meet';
import type { SessionLookupByMeet } from '@/lib/saved-schedule-lookup';
import type { SavedSession } from '@/lib/saved-sessions-store';
import type { CalendarSession } from '@/utils/calendar';
import { makeLookupKey } from '@/utils/session';
import { resolveWeighInTime } from '@/utils/time';
import { parseClockTime, parseMeetCalendarDay } from '@/utils/timezone';

export interface CalendarExportRow {
  sessionNumber: number;
  platform: string;
  date: string;
  startTime: string;
  weighInTime: string;
  weightClass: string;
}

export function hasCalendarTimes(date: string, startTime: string): boolean {
  if (!date || !startTime || !parseMeetCalendarDay(date)) return false;
  try {
    parseClockTime(startTime);
    return true;
  } catch {
    return false;
  }
}

export interface CalendarExportPlan {
  sessions: CalendarSession[];
  skipped: number;
}

export function groupCalendarSessions(
  rows: readonly CalendarExportRow[],
  meet: MeetName,
  unscheduled: readonly LiftResult[] = [],
): CalendarExportPlan {
  const sessions = new Map<string, { session: CalendarSession; classes: string[] }>();
  const untimed = new Set<string>();
  for (const row of rows) {
    const key = makeLookupKey(row.sessionNumber, row.platform);
    if (!hasCalendarTimes(row.date, row.startTime)) {
      untimed.add(key);
      continue;
    }
    const weightClass = row.weightClass?.trim() ?? '';
    const existing = sessions.get(key);
    if (existing) {
      if (weightClass && !existing.classes.includes(weightClass)) {
        existing.classes.push(weightClass);
      }
      continue;
    }
    sessions.set(key, {
      session: {
        date: row.date,
        startTime: row.startTime,
        weighInTime: row.weighInTime,
        sessionNumber: row.sessionNumber.toString(),
        platform: row.platform,
        weightClass: '',
        meet,
      },
      classes: weightClass ? [weightClass] : [],
    });
  }
  const unplaced = new Set(untimed);
  for (const athlete of unscheduled) {
    if (athlete.session) unplaced.add(makeLookupKey(athlete.session.number, athlete.session.platform));
  }
  return {
    sessions: Array.from(sessions.values(), ({ session, classes }) => ({
      ...session,
      weightClass: classes.join(', '),
    })),
    skipped: unplaced.size,
  };
}

export function calendarSessionsFromSaved(
  sessions: readonly SavedSession[],
  lookupByMeet: SessionLookupByMeet,
  allowedMeetNames: ReadonlySet<string>,
): { sessions: CalendarSession[]; skipped: number } {
  const events: CalendarSession[] = [];
  for (const session of sessions) {
    if (!session.meet || !isMeetName(session.meet, allowedMeetNames)) continue;
    const meetLookup = lookupByMeet.get(session.meet);
    if (!meetLookup) continue;
    const lookup = meetLookup.get(makeLookupKey(session.sessionNumber, session.platform));
    const startTime = lookup ? lookup.startTime : session.startTime;
    const weighInTime =
      lookup?.weighInTime || resolveWeighInTime(session.startTime, session.weighInTime);
    const date = lookup?.fullDate || '';
    if (!hasCalendarTimes(date, startTime)) continue;
    events.push({
      date,
      startTime,
      weighInTime,
      sessionNumber: session.sessionNumber.toString(),
      platform: session.platform,
      weightClass: lookup?.weightClass || session.weightClass,
      meet: session.meet,
    });
  }
  return { sessions: events, skipped: sessions.length - events.length };
}
