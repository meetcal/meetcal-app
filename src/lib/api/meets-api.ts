import * as Effect from 'effect/Effect';

import { filterSessionAthletes } from '@/lib/athletes';
import { LiftResult } from '@/data/types/athletes';
import { Meet, MeetName } from '@/data/types/meet';
import { getTrustedNow } from '@/lib/api/server-clock';
import { freshlyRead, freshValue, revalidated, type TaggedAnswer } from '@/lib/api/revalidated-reads';
import { mapApiMeet, mapApiSchedule, validateApiMeetDetails, validateApiMeets, validateApiSchedule } from '@/lib/api/api-meet-mappers';
import { MeetCalApiError, decodeJsonText, reading, requested, type ReadFailure } from '@/lib/api/meetcal-api';
import { assertArray } from '@/lib/api/api-validators';
import { readApiAthletes } from '@/lib/api/api-athlete-mappers';
import { promised } from '@/lib/effects';

function meetsWindowNow(): number {
  const hourMs = 60 * 60 * 1000;
  const now = getTrustedNow()?.getTime() ?? Date.now();
  return Math.floor(now / hourMs) * hourMs;
}

export const meetsList = Effect.suspend(() =>
  freshlyRead('/meets', 'meets:list', { now: meetsWindowNow() }, validateApiMeets, {}).pipe(
    Effect.flatMap((rows) => reading(() => rows.map((row) => mapApiMeet(row)))),
  ),
);

const isMeetUnknown = (failure: ReadFailure) => failure instanceof MeetCalApiError && failure.status === 404;

export const meetByName = (meet: string) =>
  freshlyRead('/meets/details', 'meets:details', { meet }, validateApiMeetDetails).pipe(
    Effect.flatMap((row) => reading(() => mapApiMeet(row))),
    Effect.catchIf(isMeetUnknown, () => Effect.succeed(null)),
  );

export function fetchApiMeetByName(meet: string): Promise<Meet | null> {
  return promised(meetByName(meet));
}

export const meetSchedule = (meet: MeetName, joinScope = 0) =>
  freshlyRead('/meets/schedule', 'meets:schedule', { meet }, validateApiSchedule, { meet }, joinScope).pipe(
    Effect.flatMap((rows) => reading(() => mapApiSchedule(rows))),
  );

const PLAIN_ROSTER_PATH = '/meets/athletes';

export const plainRoster = (meet: MeetName) =>
  requested({ path: PLAIN_ROSTER_PATH, fn: 'meets:athletes', kind: 'query', args: { meet } }).pipe(
    Effect.flatMap((answer) =>
      reading(() => readApiAthletes(assertArray(decodeJsonText(answer, PLAIN_ROSTER_PATH), PLAIN_ROSTER_PATH), PLAIN_ROSTER_PATH)),
    ),
  );

const SESSIONS_ROSTER_PATH = '/meets/athletes-sessions';

const sessionsRosterRead = (args: Record<string, unknown>, options?: { knownTag: string | null; joinScope: number }) =>
  revalidated(SESSIONS_ROSTER_PATH, 'meets:athletesSessions', args, (json) => assertArray(json, SESSIONS_ROSTER_PATH), options);

export const taggedRoster = (meet: MeetName, knownTag: string | null, joinScope = 0) =>
  sessionsRosterRead({ meet }, { knownTag, joinScope }).pipe(
    Effect.map((answer): TaggedAnswer<LiftResult[]> =>
      answer.status === 'unchanged' ? answer : { ...answer, value: readApiAthletes(answer.value, SESSIONS_ROSTER_PATH) },
    ),
  );

export const sessionRoster = (meet: MeetName, sessionNumber: number, platform: string) =>
  sessionsRosterRead({ meet, sessionNumber }).pipe(
    Effect.flatMap((answer) =>
      reading(() =>
        filterSessionAthletes(readApiAthletes(freshValue(answer, SESSIONS_ROSTER_PATH), SESSIONS_ROSTER_PATH), sessionNumber, platform),
      ),
    ),
  );
