import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { MeetConfig, MeetName } from '../types/meet';
import { bugsAsFailures } from '@/lib/effects';
import { knownMeet } from '@/lib/database/meets-fetch';
import { formatTo12Hour } from '@/utils/time';
import { formatVenueLocation } from '@/lib/venue-address';
import { knownMeetZone, meetTimeZoneLabel, resolvedMeetTimeZone } from '@/utils/timezone';

const MEET_CONFIG_TTL_MS = 5 * 60 * 1000;

type CachedMeetConfig = { config: MeetConfig; fetchedAt: number };

const meetConfigCache = new Map<string, CachedMeetConfig>();

export function clearMeetConfigCache(meetName?: MeetName): void {
  if (meetName === undefined) {
    meetConfigCache.clear();
    return;
  }
  meetConfigCache.delete(meetName);
}

class MeetNotFound extends Data.TaggedError('MeetNotFound')<{ message: string }> {}

export const meetConfig = Effect.fnUntraced(function* (meetName: MeetName) {
  const cached = meetConfigCache.get(meetName);
  if (cached && Date.now() - cached.fetchedAt < MEET_CONFIG_TTL_MS) {
    return cached.config;
  }

  const meet = yield* knownMeet(meetName);
  if (!meet) {
    if (cached) return cached.config;
    return yield* new MeetNotFound({ message: `Meet not found: ${meetName}` });
  }

  const config: MeetConfig = {
    name: meet.name,
    venue: meet.venue,
    time: meet.time,
    dates: meet.dates,
    timeZoneUnknown: meet.timeZoneUnknown === true,
  };

  meetConfigCache.set(meetName, { config, fetchedAt: Date.now() });
  return config;
});

export const meetTimeZoneOrNull = (meetName: MeetName): Effect.Effect<string | null> =>
  meetConfig(meetName).pipe(
    Effect.map(resolvedMeetTimeZone),
    bugsAsFailures,
    Effect.catch(() => Effect.succeed(null)),
  );

export function formatTimeWithZone(timeStr: string, meet: MeetName, dateYmd: string): string {
  const config = meetConfigCache.get(meet)?.config;
  if (!config) {
    throw new Error('Meet config not found. Read it with meetConfig first.');
  }
  const label = meetTimeZoneLabel(knownMeetZone(config), dateYmd);
  return label ? `${formatTo12Hour(timeStr)} ${label}` : formatTo12Hour(timeStr);
}

export function getMeetVenueLocation(meet: MeetName): string {
  const config = meetConfigCache.get(meet)?.config;
  if (!config) {
    throw new Error('Meet config not found. Read it with meetConfig first.');
  }
  return formatVenueLocation(config.venue, config.name);
}
