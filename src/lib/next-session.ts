import { convertToUTC } from "@/data/meets/config";
import { Meet, MeetName } from "@/data/types/meet";
import { SavedSession } from "@/lib/saved-sessions-store";
import { getCalendarDateInTimeZone } from "@/utils/dateTime";
import { resolvedMeetTimeZone } from "@/utils/timezone";

export const STARTED_GRACE_MS = 30 * 60 * 1000;

export function getTodayInMeetTimeZone(timeZone: string, now: Date = new Date()): string {
  return getCalendarDateInTimeZone(timeZone, now);
}

export function isMeetTodayOrOngoing(
  meetDetails: Meet,
  timeZone: string,
  now: Date = new Date(),
): boolean {
  if (meetDetails.status === "ongoing") return true;
  const today = getTodayInMeetTimeZone(timeZone, now);
  const start = (meetDetails.dates?.start ?? "").slice(0, 10);
  const end = (meetDetails.dates?.end ?? "").slice(0, 10);
  if (!start || !end) return false;
  return today >= start && today <= end;
}

export type NextSessionSelection = {
  session: SavedSession;
  startMs: number;
};

export function selectNextSession(
  savedSessions: SavedSession[],
  selectedMeet: MeetName | null,
  meetDetails: Meet | null,
  now: Date,
): NextSessionSelection | null {
  const timeZoneIdentifier = resolvedMeetTimeZone(meetDetails);
  if (!selectedMeet || !meetDetails || timeZoneIdentifier === null) return null;
  if (!isMeetTodayOrOngoing(meetDetails, timeZoneIdentifier, now)) return null;

  const nowMs = now.getTime();
  let best: NextSessionSelection | null = null;
  for (const session of savedSessions) {
    if (session.meet !== selectedMeet) continue;
    if (!session.startTime || !session.date) continue;

    let startMs: number;
    try {
      startMs = convertToUTC(
        session.startTime,
        session.date,
        timeZoneIdentifier,
      ).getTime();
    } catch {
      continue;
    }
    if (Number.isNaN(startMs)) continue;
    if (startMs <= nowMs - STARTED_GRACE_MS) continue;

    if (!best || startMs < best.startMs) {
      best = { session, startMs };
    }
  }
  return best;
}
