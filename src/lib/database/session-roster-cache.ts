import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';

import type { LiftResult } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import { filterSessionAthletes, normalizeLiftResults, normalizePlatformKey } from '@/lib/athletes';
import { decoding, logged, loggedAs, storage } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { inMeetTurn } from './offline-store-index';
import { SESSION_ATHLETES_KEY_PREFIX, getSessionAthletesKey } from './offline-storage-keys';
import { removeAllStored, storeTexts } from './storage-batches';
import { storedMeetData } from './meet-data-reads';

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

export async function saveSessionAthletes(
  meetId: MeetName | string,
  sessionNumber: number,
  platform: string,
  athletes: LiftResult[],
): Promise<void> {
  if (athletes.length === 0) return;
  await promised(
    inMeetTurn(
      String(meetId),
      storage(() =>
        AsyncStorage.setItem(getSessionAthletesKey(meetId, sessionNumber, platform), JSON.stringify(athletes)),
      ).pipe(Effect.tapError(logged('Error saving session athletes:'))),
    ),
  );
}

const sessionEntries = (meetId: string, athletes: LiftResult[]) =>
  Array.from(groupAthletesBySession(athletes)).map(([groupKey, group]): [string, string] => {
    const [sessionNumber, platform = ''] = groupKey.split(':');
    return [getSessionAthletesKey(meetId, Number(sessionNumber), platform), JSON.stringify(group)];
  });

export const sessionAthletesStored = Effect.fnUntraced(function* (meetId: MeetName | string, athletes: LiftResult[]) {
  const { entries, prefix } = yield* decoding(() => ({
    entries: sessionEntries(meetId, athletes),
    prefix: `${SESSION_ATHLETES_KEY_PREFIX}${encodeURIComponent(meetId)}:`,
  }));
  yield* storeTexts(entries);

  const current = new Set(entries.map(([key]) => key));
  const storedKeys = yield* storage(() => AsyncStorage.getAllKeys());
  yield* removeAllStored(storedKeys.filter((key) => key.startsWith(prefix) && !current.has(key)));
});

const completeRoster = (payload: string): LiftResult[] => {
  const parsed: unknown = JSON.parse(payload);
  if (!Array.isArray(parsed)) return [];
  const athletes = normalizeLiftResults(parsed);
  return athletes.length === parsed.length ? athletes : [];
};

const cachedSessionRoster = Effect.fnUntraced(function* (meetId: MeetName, sessionNumber: number, platform: string) {
  const payload = yield* storage(() => AsyncStorage.getItem(getSessionAthletesKey(meetId, sessionNumber, platform)));
  return yield* decoding(() => filterSessionAthletes(payload ? completeRoster(payload) : [], sessionNumber, platform));
});

const sessionAthletes = Effect.fnUntraced(function* (meetId: MeetName, sessionNumber: number, platform: string) {
  const cached = yield* cachedSessionRoster(meetId, sessionNumber, platform).pipe(
    Effect.catch(loggedAs<LiftResult[]>([], 'Error getting session athletes from cache:')),
  );
  if (cached.length > 0) return cached;
  return yield* storedMeetData(meetId).pipe(
    Effect.flatMap((meetData) => decoding(() => filterSessionAthletes(meetData.athletes, sessionNumber, platform))),
    Effect.catch(loggedAs<LiftResult[]>([], 'Error getting session athletes from meet cache:')),
  );
});

export function getSessionAthletesFromMeetCache(meetId: MeetName, sessionNumber: number, platform: string): Promise<LiftResult[]> {
  return promised(sessionAthletes(meetId, sessionNumber, platform));
}
