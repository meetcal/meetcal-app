import * as Effect from 'effect/Effect';

import { filterSessionAthletes } from '@/lib/athletes';
import { LiftResult } from '@/data/types/athletes';
import { Meet, MeetName } from '@/data/types/meet';
import type { Schedule } from '@/types/schedule';
import { getTrustedNow } from '@/lib/api/server-clock';
import { getRevalidated, revalidated, type TaggedAnswer } from '@/lib/api/revalidated-reads';
import { mapApiMeet, mapApiSchedule, validateApiMeetDetails, validateApiMeets, validateApiSchedule } from '@/lib/api/api-meet-mappers';
import { MeetCalApiError, decodeJsonText, reading, requested } from '@/lib/api/meetcal-api';
import { promised } from '@/lib/effects';
import { assertArray } from '@/lib/api/api-validators';
import { readApiAthletes } from '@/lib/api/api-athlete-mappers';

function meetsWindowNow(): number {
  const hourMs = 60 * 60 * 1000;
  const now = getTrustedNow()?.getTime() ?? Date.now();
  return Math.floor(now / hourMs) * hourMs;
}

export async function fetchApiMeets(): Promise<Meet[]> {
  const rows = await getRevalidated('/meets', 'meets:list', { now: meetsWindowNow() }, validateApiMeets, {});
  return rows.map((row) => mapApiMeet(row));
}

export async function fetchApiMeetByName(meet: string): Promise<Meet | null> {
  try {
    const row = await getRevalidated('/meets/details', 'meets:details', { meet }, validateApiMeetDetails);
    return row ? mapApiMeet(row) : null;
  } catch (error) {
    if (error instanceof MeetCalApiError && error.status === 404) return null;
    throw error;
  }
}

export async function fetchApiSchedule(meet: MeetName): Promise<Schedule> {
  const rows = await getRevalidated('/meets/schedule', 'meets:schedule', { meet }, validateApiSchedule);
  return mapApiSchedule(rows);
}

const PLAIN_ROSTER_PATH = '/meets/athletes';

export const plainRoster = (meet: MeetName) =>
  requested({ path: PLAIN_ROSTER_PATH, fn: 'meets:athletes', kind: 'query', args: { meet } }).pipe(
    Effect.flatMap((answer) =>
      reading(() => readApiAthletes(assertArray(decodeJsonText(answer, PLAIN_ROSTER_PATH), PLAIN_ROSTER_PATH), PLAIN_ROSTER_PATH)),
    ),
  );

export function fetchApiAthletes(meet: MeetName): Promise<LiftResult[]> {
  return promised(plainRoster(meet));
}

function validateApiAthletesWithSession(json: unknown): unknown[] {
  return assertArray(json, '/meets/athletes-sessions');
}

export const taggedRoster = (meet: MeetName, knownTag: string | null) =>
  revalidated('/meets/athletes-sessions', 'meets:athletesSessions', { meet }, validateApiAthletesWithSession, { knownTag }).pipe(
    Effect.map((answer): TaggedAnswer<LiftResult[]> =>
      answer.status === 'unchanged' ? answer : { ...answer, value: readApiAthletes(answer.value, '/meets/athletes-sessions') },
    ),
  );

export async function fetchApiAthletesWithSession(
  meet: MeetName,
  sessionNumber?: number,
  platform?: string,
): Promise<LiftResult[]> {
  const filterLocally = sessionNumber != null && !!platform;
  const rows = await getRevalidated(
    '/meets/athletes-sessions',
    'meets:athletesSessions',
    {
      meet,
      sessionNumber: sessionNumber ?? undefined,
      platform: filterLocally ? undefined : platform,
    },
    validateApiAthletesWithSession,
  );
  const athletes = readApiAthletes(rows, '/meets/athletes-sessions');
  return filterLocally ? filterSessionAthletes(athletes, sessionNumber, platform) : athletes;
}
