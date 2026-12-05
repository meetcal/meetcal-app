import { convertToUTC, getMeetConfig } from '@/data/meets/config';
import { MeetName } from '@/data/types/meet';
import { fetchUserPreferences } from '@/lib/api/user-preferences-api';
import { refreshServerClock, MAX_PLAUSIBLE_CLOCK_SKEW_MS } from '@/lib/api/server-clock';
import { devLog } from '@/lib/logger';
import { buildSessionScheduleLookup, withScheduleTimes } from '@/lib/saved-schedule-lookup';
import { tokenBelongsTo } from '@/lib/saved-sessions-outbox';
import type { SavedSession } from '@/lib/saved-sessions-store';
import type { SessionScheduleLookup } from '@/types/saved';
import type { Schedule } from '@/types/schedule';
import { hasSessionPassedAutoUnsaveWindow } from '@/utils/time';
import { resolvedMeetTimeZone } from '@/utils/timezone';

export async function findExpiredSessionIds(
  sessions: SavedSession[],
  now: Date,
  readSchedule?: (meet: MeetName) => Promise<Schedule>,
): Promise<string[]> {
  const timeZoneByMeet = new Map<MeetName, string | null>();
  const lookupByMeet = new Map<MeetName, Map<string, SessionScheduleLookup> | null>();
  const expiredIds: string[] = [];

  const startOf = (session: SavedSession, timeZone: string): number | null => {
    if (!session.startTime || !session.date) return null;
    try {
      const startMs = convertToUTC(session.startTime, session.date, timeZone).getTime();
      return Number.isNaN(startMs) ? null : startMs;
    } catch {
      return null;
    }
  };

  for (const session of sessions) {
    const hasSavedStart = Boolean(session.startTime && session.date);
    if (!hasSavedStart && !readSchedule) continue;

    let timeZone = timeZoneByMeet.get(session.meet);
    if (timeZone === undefined) {
      try {
        timeZone = resolvedMeetTimeZone(await getMeetConfig(session.meet));
      } catch {
        timeZone = null;
      }
      timeZoneByMeet.set(session.meet, timeZone);
    }
    if (timeZone === null) continue;

    const savedStart = hasSavedStart ? startOf(session, timeZone) : null;
    if (hasSavedStart && savedStart === null) continue;

    let lookup = lookupByMeet.get(session.meet);
    if (lookup === undefined) {
      const schedule = readSchedule
        ? await readSchedule(session.meet).catch(() => [] as Schedule)
        : [];
      lookup = schedule.length > 0 ? buildSessionScheduleLookup(schedule) : null;
      lookupByMeet.set(session.meet, lookup);
    }
    const scheduled = withScheduleTimes(session, lookup);
    const scheduleStart = scheduled === session ? null : startOf(scheduled, timeZone);
    const latestStart =
      savedStart === null ? scheduleStart : Math.max(savedStart, scheduleStart ?? savedStart);
    if (latestStart === null) continue;

    if (hasSessionPassedAutoUnsaveWindow(new Date(latestStart), now)) {
      expiredIds.push(session.id);
    }
  }
  return expiredIds;
}

export interface PruneStartedSessionsDeps {
  clerkUserId: string | null | undefined;
  isSubscribed: () => boolean | null;
  isActive: (userId: string) => boolean;
  getToken: () => Promise<string | null>;
  readStoredSessions: () => Promise<SavedSession[]>;
  removeSession: (sessionId: string) => Promise<boolean>;
  readSchedule?: (meet: MeetName) => Promise<Schedule>;
}

export async function pruneStartedSessions(deps: PruneStartedSessionsDeps): Promise<void> {
  if (!deps.clerkUserId || deps.isSubscribed() !== true) return;
  const userId = deps.clerkUserId;
  const stillThisUser = () => deps.isActive(userId);

  let token: string | null = null;
  try {
    token = await deps.getToken();
  } catch (tokenError) {
    console.error('pruneStartedSessions: Clerk getToken() failed', tokenError);
    return;
  }
  if (!token || !stillThisUser() || !tokenBelongsTo(token, userId)) return;

  let autoUnsaveEnabled = false;
  const requestedAt = Date.now();
  try {
    const prefs = await fetchUserPreferences(token);
    autoUnsaveEnabled = prefs.auto_unsave_started_sessions;
  } catch (error) {
    console.error('pruneStartedSessions: failed to fetch preferences', error);
    return;
  }
  if (!autoUnsaveEnabled || !stillThisUser()) return;

  const clock = await refreshServerClock();
  if (!clock || clock.sampledAt < requestedAt) {
    devLog('pruneStartedSessions: no fresh server clock sample, skipping');
    return;
  }
  if (Math.abs(clock.skewMs) > MAX_PLAUSIBLE_CLOCK_SKEW_MS) {
    devLog('pruneStartedSessions: device clock is off by', clock.skewMs, 'ms, skipping');
    return;
  }

  const sessions = await deps.readStoredSessions();
  if (sessions.length === 0 || !stillThisUser()) return;

  const expiredIds = await findExpiredSessionIds(
    sessions,
    new Date(Date.now() + clock.skewMs),
    deps.readSchedule,
  );

  for (const id of expiredIds) {
    if (!stillThisUser() || deps.isSubscribed() !== true) return;
    await deps.removeSession(id);
  }
}
