import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';

import type { LiftResult } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import { filterSessionAthletes, normalizePlatformKey } from '@/lib/athletes';
import { allStorageKeys, decoding, logged, loggedAs, storage } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { inMeetTurn } from './offline-store-index';
import { getSessionAthletesKey, sessionAthletesKeyPrefix } from './offline-storage-keys';
import { removeAllStored, storeTexts } from './storage-batches';
import { completeRoster, storedMeetData } from './meet-data-reads';
import { usablePackage } from './meet-package-store';
import { isOfflineCopy } from './meet-package-health';
import { isClearRunning, wasClearedSince, type ClearEpoch } from './offline-clears';

function groupAthletesBySession(athletes: LiftResult[]) {
  const groups = new Map<string, LiftResult[]>();

  athletes.forEach((athlete) => {
    const session = athlete.session;
    if (!session) return;

    const key = `${session.number}:${normalizePlatformKey(session.platform)}`;
    const group = groups.get(key) ?? [];
    group.push(athlete);
    groups.set(key, group);
  });

  return groups;
}

const sessionStored = Effect.fnUntraced(function* (
  meetId: MeetName,
  sessionNumber: number,
  platform: string,
  athletes: LiftResult[],
  requestedAt: ClearEpoch,
) {
  if (isClearRunning(meetId) || wasClearedSince(meetId, requestedAt) || (yield* isOfflineCopy(meetId))) return;
  yield* storage(async () => AsyncStorage.setItem(getSessionAthletesKey(meetId, sessionNumber, platform), JSON.stringify(athletes)));
});

export const sessionRosterSaved = (meetId: MeetName, sessionNumber: number, platform: string, athletes: LiftResult[], requestedAt: ClearEpoch) =>
  athletes.length === 0
    ? Effect.void
    : inMeetTurn(
        meetId,
        sessionStored(meetId, sessionNumber, platform, athletes, requestedAt).pipe(Effect.tapError(logged('Error saving session athletes:'))),
      );

export function saveSessionAthletes(...asked: Parameters<typeof sessionRosterSaved>): Promise<void> {
  return promised(sessionRosterSaved(...asked));
}

const sessionEntries = (meetId: string, athletes: LiftResult[]) =>
  Array.from(groupAthletesBySession(athletes)).map(([groupKey, group]): [string, string] => {
    const [sessionNumber, platform = ''] = groupKey.split(':');
    return [getSessionAthletesKey(meetId, Number(sessionNumber), platform), JSON.stringify(group)];
  });

export const sessionAthletesStored = Effect.fnUntraced(function* (meetId: MeetName | string, athletes: LiftResult[]) {
  const { entries, prefix } = yield* decoding(() => ({
    entries: sessionEntries(meetId, athletes),
    prefix: sessionAthletesKeyPrefix(meetId),
  }));
  yield* storeTexts(entries);

  const current = new Set(entries.map(([key]) => key));
  const storedKeys = yield* allStorageKeys;
  yield* removeAllStored(storedKeys.filter((key) => key.startsWith(prefix) && !current.has(key)));
});

const cachedSessionRoster = Effect.fnUntraced(function* (meetId: MeetName, sessionNumber: number, platform: string) {
  const payload = yield* storage(() => AsyncStorage.getItem(getSessionAthletesKey(meetId, sessionNumber, platform)));
  return yield* decoding(() => filterSessionAthletes((payload && completeRoster(payload)) || [], sessionNumber, platform));
});

export const storedSessionRoster = Effect.fnUntraced(
  function* (meetId: MeetName, sessionNumber: number, platform: string) {
    const pkg = yield* usablePackage(meetId);
    if (pkg) return yield* decoding(() => filterSessionAthletes(pkg.athletes, sessionNumber, platform));
    const cached = yield* cachedSessionRoster(meetId, sessionNumber, platform).pipe(
      Effect.catch(loggedAs<LiftResult[]>([], 'Error getting session athletes from cache:')),
    );
    if (cached.length > 0) return cached;
    const { athletes } = yield* storedMeetData(meetId);
    return yield* decoding(() => filterSessionAthletes(athletes, sessionNumber, platform));
  },
  (work) => work.pipe(Effect.catch(loggedAs<LiftResult[]>([], 'Error getting session athletes from meet cache:'))),
);

export function getSessionAthletesFromMeetCache(meetId: MeetName, sessionNumber: number, platform: string): Promise<LiftResult[]> {
  return promised(storedSessionRoster(meetId, sessionNumber, platform));
}
