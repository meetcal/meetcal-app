import * as Effect from 'effect/Effect';
import type * as Result from 'effect/Result';

import type { AthleteLookup, AthleteMeetResult, LiftResult } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import {
  getMockAthletesWithSession,
  isMockedMeet,
} from '@/config/dev-mock-meet';
import type { ReadFailure } from '@/lib/api/meetcal-api';
import { fetchApiAthletes, fetchApiAthletesWithSession, plainRoster, taggedRoster } from '@/lib/api/meets-api';
import type { TaggedAnswer } from '@/lib/api/revalidated-reads';
import { fetchApiRecentResultsByNames, fetchAthlete, searchApi, type AthleteRequest } from '@/lib/api/results-api';
import { promised, thrownError } from '@/lib/effects';

const athletesWithSessionInFlight = new Map<string, Promise<LiftResult[]>>();

export async function fetchAthletesWithSession(
  meet: MeetName,
  sessionNumber?: number,
  platform?: string,
): Promise<LiftResult[]> {
  if (__DEV__ && (await isMockedMeet(meet))) {
    return getMockAthletesWithSession(meet, sessionNumber, platform);
  }

  const key = `${meet}:${sessionNumber ?? ''}:${platform ?? ''}`;
  const inFlight = athletesWithSessionInFlight.get(key);
  if (inFlight) return inFlight;

  const request = fetchApiAthletesWithSession(meet, sessionNumber, platform)
    .catch((error) => {
      console.error('Error fetching athletes with session, falling back to fetchAthletes', { meet, error });
      if (sessionNumber != null || platform) {
        throw error;
      }
      return fetchAthletes(meet);
    })
    .finally(() => {
      athletesWithSessionInFlight.delete(key);
    });

  athletesWithSessionInFlight.set(key, request);
  return request;
}

type RosterAnswer = TaggedAnswer<LiftResult[]>;

const rosterInFlight = new Map<string, Promise<Result.Result<RosterAnswer, ReadFailure>>>();

const untaggedRoster = (meet: MeetName, sessionsFailure: ReadFailure) =>
  Effect.sync(() => {
    console.error('Error fetching athletes with session, falling back to fetchAthletes', { meet, error: thrownError(sessionsFailure) });
  }).pipe(
    Effect.andThen(plainRoster(meet)),
    Effect.map((value): RosterAnswer => ({ status: 'fresh', value, tag: null })),
  );

const rosterRead = Effect.fnUntraced(function* (meet: MeetName, knownTag: string | null) {
  if (__DEV__ && (yield* Effect.promise(() => isMockedMeet(meet)))) {
    return { status: 'fresh', value: getMockAthletesWithSession(meet), tag: null } satisfies RosterAnswer;
  }
  return yield* taggedRoster(meet, knownTag).pipe(Effect.catch((failure) => untaggedRoster(meet, failure)));
});

export const latestRoster = (meet: MeetName, knownTag: string | null): Effect.Effect<RosterAnswer, ReadFailure> =>
  Effect.suspend(() => {
    const key = `${meet}\u0000${knownTag ?? ''}`;
    const read =
      rosterInFlight.get(key) ??
      Effect.runPromise(Effect.result(rosterRead(meet, knownTag))).finally(() => {
        rosterInFlight.delete(key);
      });
    rosterInFlight.set(key, read);
    return Effect.promise(() => read).pipe(Effect.flatMap(Effect.fromResult));
  });

export function fetchRosterTagged(meet: MeetName, knownTag: string | null): Promise<RosterAnswer> {
  return promised(latestRoster(meet, knownTag));
}

async function fetchAthletes(meet: MeetName): Promise<LiftResult[]> {
  return fetchApiAthletes(meet);
}

export async function searchAthletesByName(query: string): Promise<string[]> {
  try {
    const response = await searchApi(query);
    return response.suggestions;
  } catch (error) {
    console.error('Error in searchAthletesByName:', error);
    throw error;
  }
}

export async function fetchAthleteResults(request: AthleteRequest): Promise<AthleteLookup> {
  return fetchAthlete(request);
}

export async function fetchRecentAthleteHistoryForNames(
  names: string[],
  cutoffDate?: string,
): Promise<AthleteMeetResult[]> {
  return fetchApiRecentResultsByNames(names, cutoffDate);
}
