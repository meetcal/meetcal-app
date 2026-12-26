import * as Effect from 'effect/Effect';

import { isRecord } from '@/lib/is-record';
import { copiedList, revalidated } from '@/lib/api/revalidated-reads';
import { assertArray, assertObject, nullableString, validateStringList } from '@/lib/api/api-validators';
import { reading, requested } from '@/lib/api/meetcal-api';

export const clubNamesTagged = (knownTag: string | null) =>
  revalidated('/clubs', 'reference:clubs', {}, (json) => validateStringList(json, '/clubs'), { knownTag }).pipe(Effect.map(copiedList));

export type ApiClubMeet = {
  meet: string;
  date: string | null;
};

function readClubMeets(response: unknown, club: string): ApiClubMeet[] {
  assertObject(response, '/clubs/meets');
  const rows = assertArray(response.meets, '/clubs/meets');
  const meets: ApiClubMeet[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const { meet, date } = row;
    if (typeof meet !== 'string' || meet.length === 0) continue;
    meets.push({ meet, date: nullableString(date) });
  }
  if (meets.length !== rows.length) {
    console.warn(`[api] /clubs/meets: dropped ${rows.length - meets.length} of ${rows.length} malformed meets`);
  }
  if (response.truncated === true && typeof __DEV__ !== 'undefined' && __DEV__) {
    console.info('[api] /clubs/meets: the server listed only the most recent meets', { club, meets: meets.length });
  }
  return meets;
}

export const clubMeets = (club: string) =>
  requested({ path: '/clubs/meets', fn: 'reference:clubMeets', kind: 'query', args: { club } }).pipe(
    Effect.flatMap((response) => reading(() => readClubMeets(response, club))),
  );

function readClubMeetStats(response: unknown): Record<string, unknown> {
  assertObject(response, '/clubs/meet-stats');
  return response;
}

export const clubMeetStats = (club: string, meet: string) =>
  requested({ path: '/clubs/meet-stats', fn: 'reference:clubMeetStats', kind: 'query', args: { club, meet } }).pipe(
    Effect.flatMap((response) => reading(() => readClubMeetStats(response))),
  );
