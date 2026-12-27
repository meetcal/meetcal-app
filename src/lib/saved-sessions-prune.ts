import * as Effect from 'effect/Effect';

import { meetTimeZoneOrNull } from '@/data/meets/config';
import { MeetName } from '@/data/types/meet';
import { userPreferences } from '@/lib/api/user-preferences-api';
import { MAX_PLAUSIBLE_CLOCK_SKEW_MS, serverClockRefreshed } from '@/lib/api/server-clock';
import { loggedAs } from '@/lib/device-storage';
import { attempting, bugsAsFailures } from '@/lib/effects';
import { devLog } from '@/lib/logger';
import { buildSessionScheduleLookup, withScheduleTimes } from '@/lib/saved-schedule-lookup';
import { tokenBelongsTo } from '@/lib/token-claims';
import type { SavedSession } from '@/lib/saved-sessions-store';
import type { SessionScheduleLookup } from '@/types/saved';
import type { Schedule } from '@/types/schedule';
import { hasSessionPassedAutoUnsaveWindow } from '@/utils/time';
import { sessionStartMs } from '@/utils/timezone';

type ReadSchedule = (meet: MeetName) => Effect.Effect<Schedule, Error>;

const NO_SCHEDULE: Schedule = [];

const scheduleLookup = (meet: MeetName, readSchedule: ReadSchedule | undefined) =>
  (readSchedule?.(meet) ?? Effect.succeed(NO_SCHEDULE)).pipe(
    bugsAsFailures,
    Effect.catch(() => Effect.succeed(NO_SCHEDULE)),
    Effect.map((schedule) => (schedule.length > 0 ? buildSessionScheduleLookup(schedule) : null)),
  );

function latestStartMs(session: SavedSession, lookup: Map<string, SessionScheduleLookup> | null, timeZone: string, savedStart: number | null) {
  const scheduled = withScheduleTimes(session, lookup);
  const scheduleStart = scheduled === session ? null : sessionStartMs(scheduled, timeZone);
  return savedStart === null ? scheduleStart : Math.max(savedStart, scheduleStart ?? savedStart);
}

export const expiredSessionIds = Effect.fnUntraced(function* (sessions: SavedSession[], now: Date, readSchedule?: ReadSchedule) {
  const timeZoneByMeet = new Map<MeetName, string | null>();
  const lookupByMeet = new Map<MeetName, Map<string, SessionScheduleLookup> | null>();
  const expiredIds: string[] = [];

  for (const session of sessions) {
    const hasSavedStart = Boolean(session.startTime && session.date);
    if (!hasSavedStart && !readSchedule) continue;

    let timeZone = timeZoneByMeet.get(session.meet);
    if (timeZone === undefined) {
      timeZone = yield* meetTimeZoneOrNull(session.meet);
      timeZoneByMeet.set(session.meet, timeZone);
    }
    if (timeZone === null) continue;

    const savedStart = sessionStartMs(session, timeZone);
    if (hasSavedStart && savedStart === null) continue;

    let lookup = lookupByMeet.get(session.meet);
    if (lookup === undefined) {
      lookup = yield* scheduleLookup(session.meet, readSchedule);
      lookupByMeet.set(session.meet, lookup);
    }
    const latestStart = latestStartMs(session, lookup, timeZone, savedStart);
    if (latestStart !== null && hasSessionPassedAutoUnsaveWindow(new Date(latestStart), now)) expiredIds.push(session.id);
  }
  return expiredIds;
});

export interface PruneStartedSessionsDeps {
  clerkUserId: string | null | undefined;
  isSubscribed: () => boolean | null;
  isActive: (userId: string) => boolean;
  getToken: () => Promise<string | null>;
  readStoredSessions: () => Effect.Effect<SavedSession[], Error>;
  removeSession: (sessionId: string) => Effect.Effect<boolean, Error>;
  readSchedule?: ReadSchedule;
}

const autoUnsaveIsOn = (token: string) =>
  userPreferences(token).pipe(
    Effect.map((preferences) => preferences.auto_unsave_started_sessions),
    bugsAsFailures,
    Effect.catch(loggedAs<boolean>(false, 'pruneStartedSessions: failed to fetch preferences')),
  );

const trustedSkewMs = Effect.fnUntraced(function* (requestedAt: number) {
  const clock = yield* serverClockRefreshed;
  if (!clock || clock.sampledAt < requestedAt) {
    devLog('pruneStartedSessions: no fresh server clock sample, skipping');
    return null;
  }
  if (Math.abs(clock.skewMs) > MAX_PLAUSIBLE_CLOCK_SKEW_MS) {
    devLog('pruneStartedSessions: device clock is off by', clock.skewMs, 'ms, skipping');
    return null;
  }
  return clock.skewMs;
});

export const startedSessionsPruned = Effect.fnUntraced(function* (deps: PruneStartedSessionsDeps) {
  if (!deps.clerkUserId || deps.isSubscribed() !== true) return;
  const userId = deps.clerkUserId;
  const stillThisUser = () => deps.isActive(userId);

  const token = yield* attempting(deps.getToken).pipe(
    Effect.catch(loggedAs(null, 'pruneStartedSessions: Clerk getToken() failed')),
  );
  if (!token || !stillThisUser() || !tokenBelongsTo(token, userId)) return;

  const requestedAt = Date.now();
  if (!(yield* autoUnsaveIsOn(token)) || !stillThisUser()) return;

  const skewMs = yield* trustedSkewMs(requestedAt);
  if (skewMs === null) return;

  const sessions = yield* deps.readStoredSessions();
  if (sessions.length === 0 || !stillThisUser()) return;

  const expiredIds = yield* expiredSessionIds(sessions, new Date(Date.now() + skewMs), deps.readSchedule);
  for (const id of expiredIds) {
    if (!stillThisUser() || deps.isSubscribed() !== true) return;
    yield* deps.removeSession(id);
  }
});
