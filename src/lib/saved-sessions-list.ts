import { isRecord } from '@/lib/is-record';
import { LiftResult } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import { capAthleteNames } from '@/lib/saved-sessions-outbox';
import type { SavedSession } from '@/lib/saved-sessions-store';
import type { Schedule as ScheduleType } from '@/types/schedule';
import { generateSessionId } from '@/utils/session';
import { findSessionPlatform, platformSessionTimes } from '@/lib/schedule-lookup';
import { resolveWeighInTime } from '@/utils/time';

export interface SessionUpsert {
  nextSessions: SavedSession[];
  updatedSession: SavedSession;
  previousSession: SavedSession | undefined;
  isUpdate: boolean;
}

export function upsertSession(
  currentSessions: SavedSession[],
  session: SavedSession,
): SessionUpsert {
  const nextSessions = [...currentSessions];
  const existingSessionIndex = nextSessions.findIndex(s => s.id === session.id);
  const previousSession = nextSessions[existingSessionIndex];
  const updatedSession = mergedSession(session, previousSession, false);
  if (existingSessionIndex >= 0) {
    nextSessions[existingSessionIndex] = updatedSession;
  } else {
    nextSessions.push(updatedSession);
  }
  return {
    nextSessions,
    updatedSession,
    previousSession,
    isUpdate: existingSessionIndex >= 0,
  };
}

function sameSession(a: SavedSession, b: SavedSession): boolean {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (isRecord(value)) {
      return Object.keys(value)
        .filter((key) => value[key] !== undefined)
        .sort()
        .map((key) => [key, canonical(value[key])]);
    }
    return value;
  };
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

export function revertRefusedSave(
  currentSessions: SavedSession[],
  refused: SavedSession,
  previousSession: SavedSession | undefined,
): SavedSession[] | null {
  const index = currentSessions.findIndex(s => s.id === refused.id);
  const current = currentSessions[index];
  if (!current || !sameSession(current, refused)) {
    return null;
  }
  const next = [...currentSessions];
  if (previousSession) next[index] = previousSession;
  else next.splice(index, 1);
  return next;
}

export function sessionFromSchedule(
  schedule: ScheduleType,
  meet: MeetName,
  sessionNumber: number,
  platform: string,
): SavedSession | null {
  const match = findSessionPlatform(schedule, sessionNumber, platform);
  if (!match?.platform) return null;
  return {
    id: generateSessionId(meet, sessionNumber, platform),
    meet,
    sessionNumber,
    platform,
    weightClass: match.platform.weightClass,
    ...platformSessionTimes(match.session, match.platform),
    date: match.day.fullDate,
  };
}

export function sessionsFromAthletes(
  athletes: LiftResult[],
  meet: MeetName,
  schedule: ScheduleType,
): SavedSession[] {
  const sessionMap = new Map<string, { session: SavedSession, athletes: string[] }>();

  athletes
    .filter(athlete => athlete.session)
    .forEach(athlete => {
      const sessionId = generateSessionId(meet, athlete.session!.number, athlete.session!.platform);

      if (!sessionMap.has(sessionId)) {
        const scheduled = sessionFromSchedule(
          schedule,
          meet,
          athlete.session!.number,
          athlete.session!.platform,
        );

        if (scheduled) {
          sessionMap.set(sessionId, { session: { ...scheduled, athleteNames: [] }, athletes: [] });
        } else {
          const fallbackStartTime = athlete.session?.startTime ?? '';
          sessionMap.set(sessionId, {
            session: {
              id: sessionId,
              meet,
              sessionNumber: athlete.session!.number,
              platform: athlete.session!.platform,
              weightClass: athlete.weightClass ?? '',
              startTime: fallbackStartTime,
              weighInTime: resolveWeighInTime(fallbackStartTime, athlete.session?.weighInTime),
              date: athlete.session?.date ?? '',
              athleteNames: []
            },
            athletes: []
          });
        }
      }

      const sessionData = sessionMap.get(sessionId);
      if (sessionData) {
        sessionData.athletes.push(athlete.name);
      }
    });

  return Array.from(sessionMap.values()).map(({ session, athletes: names }) => {
    return {
      ...session,
      athleteNames: [...new Set(names)]
    };
  });
}

function mergedSession(session: SavedSession, previous: SavedSession | undefined, includePreviousNames: boolean): SavedSession {
  const updated = { ...previous, ...session };
  if (includePreviousNames && previous) {
    updated.athleteNames = [...new Set([...(previous.athleteNames ?? []), ...(session.athleteNames ?? [])])];
  }
  if (updated.athleteNames) updated.athleteNames = capAthleteNames(updated.athleteNames);
  return updated;
}

export function mergeSessionBatch(current: SavedSession[], rows: SavedSession[]) {
  const byId = new Map(current.map((row) => [row.id, row]));
  const saves = rows.map((row) => {
    const previousSession = byId.get(row.id);
    const updatedSession = mergedSession(row, previousSession, true);
    byId.set(row.id, updatedSession);
    return { updatedSession, previousSession, isUpdate: previousSession !== undefined };
  });
  return { next: [...byId.values()], saves };
}

export function countSessionsOutsideMeet(
  sessions: readonly SavedSession[],
  meet: MeetName | null,
): number {
  return sessions.filter((session) => session.meet !== meet).length;
}

export function savedTabMeetNames(
  availableMeets: readonly { name: string }[],
  selectedMeet: MeetName | null,
): Set<string> {
  const names = new Set(availableMeets.map((meet) => meet.name));
  if (selectedMeet) names.add(selectedMeet);
  return names;
}
