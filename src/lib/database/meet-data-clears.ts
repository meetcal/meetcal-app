import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';

import { inTurn } from '@/lib/data/write-chain';
import { decoding, logged, loggedAs, removeStored, storage } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { MeetName } from '@/data/types/meet';
import { packageEtagCleared } from './package-etags';
import { runMeetClear } from './offline-clears';
import { inMeetTurn, offlineStore, storeUpdatedInTurn } from './offline-store-index';
import { storedAthletes } from './meet-data-reads';
import { allDownloadsForgotten, downloadedMeetIds, downloadForgotten, readableDownloadedMeetIds } from './meet-downloads-registry';
import { liftingResultsCleared } from './lifting-results-blob';
import {
  ATHLETES_KEY_PREFIX,
  athletesStorageKey,
  LIFTING_RESULTS_CHUNK_MARKER,
  LIFTING_RESULTS_KEY_PREFIX,
  liftingResultsStorageKey,
  SCHEDULE_KEY_PREFIX,
  scheduleStorageKey,
  SESSION_ATHLETES_KEY_PREFIX,
} from './offline-storage-keys';
import { removeAllStored } from './storage-batches';
import { historyExclusiveToRosterPruned } from './athlete-history-clears';

type MeetClearOptions = {
  storageKeys?: readonly string[];
  pruneHistory?: boolean;
  downloadsForgotten?: boolean;
};

export const allStorageKeys = storage(() => AsyncStorage.getAllKeys());

function leftoverMeetKeys(meet: MeetName, storageKeys: readonly string[]): string[] {
  const sessionAthletesPrefix = `${SESSION_ATHLETES_KEY_PREFIX}${encodeURIComponent(meet)}:`;
  const chunkPrefix = `${liftingResultsStorageKey(meet)}${LIFTING_RESULTS_CHUNK_MARKER}`;
  return storageKeys.filter((key) => key.startsWith(sessionAthletesPrefix) || key.startsWith(chunkPrefix));
}

const meetDataRemoved = Effect.fnUntraced(function* (meet: MeetName, options: MeetClearOptions) {
  yield* packageEtagCleared(meet);
  const rosterNames = options.pruneHistory === false ? [] : (yield* storedAthletes(meet)).map((athlete) => athlete.name);
  if (!options.downloadsForgotten) yield* downloadForgotten(meet);
  yield* removeStored(scheduleStorageKey(meet));
  yield* removeStored(athletesStorageKey(meet));
  yield* liftingResultsCleared(liftingResultsStorageKey(meet));
  const keys = options.storageKeys ?? (yield* allStorageKeys);
  yield* removeAllStored(yield* decoding(() => leftoverMeetKeys(meet, keys)));
  if (rosterNames.length > 0) yield* historyExclusiveToRosterPruned(meet, rosterNames, yield* offlineStore, keys);
  yield* storeUpdatedInTurn((store) => {
    delete store.meets[meet];
  });
});

export const meetDataCleared = (meet: MeetName, options: MeetClearOptions = {}) =>
  inTurn(
    (task) => runMeetClear(meet, task),
    inMeetTurn(meet, meetDataRemoved(meet, options).pipe(Effect.tapError(logged('Error clearing meet data:')))),
  );

export function clearMeetData(meet: MeetName, options?: MeetClearOptions): Promise<void> {
  return promised(meetDataCleared(meet, options));
}

function meetIdOfStorageKey(key: string): string | null {
  if (key.startsWith(SESSION_ATHLETES_KEY_PREFIX)) {
    const rest = key.slice(SESSION_ATHLETES_KEY_PREFIX.length);
    const end = rest.indexOf(':');
    if (end <= 0) return null;
    try {
      return decodeURIComponent(rest.slice(0, end));
    } catch {
      return null;
    }
  }
  for (const prefix of [SCHEDULE_KEY_PREFIX, ATHLETES_KEY_PREFIX, LIFTING_RESULTS_KEY_PREFIX]) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    const chunkAt = rest.indexOf(LIFTING_RESULTS_CHUNK_MARKER);
    const meetId = chunkAt === -1 ? rest : rest.slice(0, chunkAt);
    return meetId.length > 0 ? meetId : null;
  }
  return null;
}

export const storedMeets = Effect.fnUntraced(function* (extraMeetIds: Iterable<string> = []) {
  const store = yield* offlineStore;
  const storageKeys = yield* allStorageKeys;
  const meetIds = new Set<string>([...extraMeetIds, ...Object.keys(store.meets)]);
  for (const key of storageKeys) {
    const meetId = meetIdOfStorageKey(key);
    if (meetId) meetIds.add(meetId);
  }
  return { meetIds: Array.from(meetIds) as MeetName[], storageKeys };
});

const allMeetDataCleared = Effect.gen(function* () {
  const downloaded = yield* downloadedMeetIds.pipe(
    Effect.catch(
      loggedAs(new Set<string>(), 'Clearing the meets found in storage; the list of downloads could not be read:'),
    ),
  );
  const { meetIds, storageKeys } = yield* storedMeets(downloaded);
  yield* allDownloadsForgotten;

  let failed = 0;
  for (const meetId of meetIds) {
    failed += yield* meetDataCleared(meetId, { storageKeys, pruneHistory: false, downloadsForgotten: true }).pipe(
      Effect.as(0),
      Effect.catch(loggedAs(1, 'Error clearing meet data during clear-all:')),
    );
  }
  return { failed };
});

export function clearAllMeetData(): Promise<{ failed: number }> {
  return promised(allMeetDataCleared.pipe(Effect.catch(loggedAs({ failed: 1 }, 'Error clearing all meet data:'))));
}

const implicitMeetDataCleared = Effect.fnUntraced(function* (exceptMeet: MeetName | undefined, skip: (meet: MeetName) => boolean) {
  const { meetIds, storageKeys } = yield* storedMeets();
  const explicitlyDownloaded = yield* readableDownloadedMeetIds;
  for (const meetId of meetIds) {
    if (meetId === exceptMeet || explicitlyDownloaded.has(meetId) || skip(meetId)) continue;
    yield* meetDataCleared(meetId, { storageKeys }).pipe(Effect.catch(logged('Error clearing implicit meet:')));
  }
});

export function clearImplicitMeetData(exceptMeet?: MeetName, options?: { skip?: (meet: MeetName) => boolean }): Promise<void> {
  return promised(
    implicitMeetDataCleared(exceptMeet, options?.skip ?? (() => false)).pipe(
      Effect.catch(logged('Error clearing implicit meet data:')),
    ),
  );
}
