import { isRecord } from '@/lib/is-record';
import { LiftResult } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import { isSamePlatform } from '@/lib/athletes';
import { capAthleteNames } from '@/lib/saved-sessions-outbox';
import type { SavedSession } from '@/lib/saved-sessions-store';
import type { Schedule as ScheduleType } from '@/types/schedule';
import { generateSessionId } from '@/utils/session';
import { platformSessionTimes } from '@/lib/schedule-lookup';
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
  let updatedSession: SavedSession;
  const previousSession =
    existingSessionIndex >= 0 ? nextSessions[existingSessionIndex] : undefined;
  if (existingSessionIndex >= 0) {
    const existingSession = nextSessions[existingSessionIndex];
    updatedSession = { ...existingSession, ...session };
  } else {
    updatedSession = { ...session };
  }
  if (updatedSession.athleteNames) {
    updatedSession.athleteNames = capAthleteNames(updatedSession.athleteNames);
  }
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
        const sessionDay = schedule.find(day =>
          day.sessions.some(s => s.number === athlete.session?.number)
        );

        const scheduleSession = sessionDay?.sessions.find(s =>
          s.number === athlete.session?.number
        );

        const platform = scheduleSession?.platforms.find(p =>
          isSamePlatform(p.platform, athlete.session?.platform)
        );

        if (sessionDay && scheduleSession && platform) {
          const { startTime, weighInTime } = platformSessionTimes(scheduleSession, platform);
          sessionMap.set(sessionId, {
            session: {
              id: sessionId,
              meet,
              sessionNumber: athlete.session!.number,
              platform: athlete.session!.platform,
              weightClass: platform.weightClass,
              startTime,
              weighInTime,
              date: sessionDay.fullDate,
              athleteNames: []
            },
            athletes: []
          });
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

export function mergeWithStoredSession(
  sessionToSave: SavedSession,
  storedSessions: SavedSession[],
): SavedSession {
  const existingLocalSession = storedSessions.find(s => s.id === sessionToSave.id);
  if (!existingLocalSession) return { ...sessionToSave };
  const combinedNames = [...new Set([...(existingLocalSession.athleteNames || []), ...(sessionToSave.athleteNames || [])])];
  return {
    ...existingLocalSession,
    ...sessionToSave,
    athleteNames: combinedNames,
  };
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
