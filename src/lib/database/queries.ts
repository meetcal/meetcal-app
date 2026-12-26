import * as Effect from 'effect/Effect';
import type * as Result from 'effect/Result';

import type { LiftResult } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import {
  getMockAthletesWithSession,
  isMockedMeet,
} from '@/config/dev-mock-meet';
import type { ReadFailure } from '@/lib/api/meetcal-api';
import { plainRoster, sessionRoster, taggedRoster } from '@/lib/api/meets-api';
import type { TaggedAnswer } from '@/lib/api/revalidated-reads';
import { logged } from '@/lib/device-storage';
import { promised, thrownError } from '@/lib/effects';
import { packageRevision } from './meet-package-store';

type Flights<A> = Map<string, Promise<Result.Result<A, ReadFailure>>>;

const joined = <A>(flights: Flights<A>, key: string, read: Effect.Effect<A, ReadFailure>): Effect.Effect<A, ReadFailure> =>
  Effect.suspend(() => {
    const flight =
      flights.get(key) ??
      Effect.runPromise(Effect.result(read)).finally(() => {
        flights.delete(key);
      });
    flights.set(key, flight);
    return Effect.promise(() => flight).pipe(Effect.flatMap(Effect.fromResult));
  });

const mockedMeet = (meet: MeetName) => (__DEV__ ? Effect.promise(() => isMockedMeet(meet)) : Effect.succeed(false));

const sessionRostersInFlight: Flights<LiftResult[]> = new Map();

const sessionRosterRead = Effect.fnUntraced(function* (meet: MeetName, sessionNumber: number, platform: string) {
  if (yield* mockedMeet(meet)) return getMockAthletesWithSession(meet, sessionNumber, platform);
  return yield* sessionRoster(meet, sessionNumber, platform).pipe(
    Effect.tapError(logged(`Error fetching the athletes of session ${sessionNumber} ${platform} of ${meet}:`)),
  );
});

export const latestSessionRoster = (meet: MeetName, sessionNumber: number, platform: string) =>
  joined(sessionRostersInFlight, `${meet}:${sessionNumber}:${platform}`, sessionRosterRead(meet, sessionNumber, platform));

export function fetchAthletesWithSession(meet: MeetName, sessionNumber: number, platform: string): Promise<LiftResult[]> {
  return promised(latestSessionRoster(meet, sessionNumber, platform));
}

export type RosterAnswer = TaggedAnswer<LiftResult[]> & { withoutTimes?: boolean };

const rostersInFlight: Flights<RosterAnswer> = new Map();

const untaggedRoster = (meet: MeetName, sessionsFailure: ReadFailure) =>
  Effect.sync(() => {
    console.error('Error fetching athletes with session, falling back to fetchAthletes', { meet, error: thrownError(sessionsFailure) });
  }).pipe(
    Effect.andThen(plainRoster(meet)),
    Effect.map((value): RosterAnswer => ({ status: 'fresh', value, tag: null, withoutTimes: true })),
  );

const rosterRead = Effect.fnUntraced(function* (meet: MeetName, knownTag: string | null, joinScope: number) {
  if (yield* mockedMeet(meet)) return { status: 'fresh', value: getMockAthletesWithSession(meet), tag: null } satisfies RosterAnswer;
  return yield* taggedRoster(meet, knownTag, joinScope).pipe(Effect.catch((failure) => untaggedRoster(meet, failure)));
});

export const latestRoster = (meet: MeetName, knownTag: string | null): Effect.Effect<RosterAnswer, ReadFailure> =>
  Effect.suspend(() => {
    const joinScope = packageRevision(meet);
    return joined(rostersInFlight, `${joinScope}:${meet}\u0000${knownTag ?? ''}`, rosterRead(meet, knownTag, joinScope));
  });
