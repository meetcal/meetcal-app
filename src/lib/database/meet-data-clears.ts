import * as Effect from 'effect/Effect';

import { inTurn } from '@/lib/data/write-chain';
import { allStorageKeys, decoding, logged, loggedAs, removeStored, tallied, totalTally, type ClearTally } from '@/lib/device-storage';
import { bugsAsFailures, promised } from '@/lib/effects';
import { MeetName } from '@/data/types/meet';
import { meetYearBestsForgotten } from './package-bests-snapshot';
import { packageEtagCleared } from './package-etags';
import { runHistoryClear, runMeetClear } from './offline-clears';
import { inMeetTurn, offlineStore, storeUpdatedInTurn } from './offline-store-index';
import { storedAthletes } from './meet-data-reads';
import { allDownloadsForgotten, downloadedMeetIds, downloadForgotten, readableDownloadedMeetIds } from './meet-downloads-registry';
import { liftingResultsCleared } from './lifting-results-blob';
import {
  athletesStorageKey,
  LIFTING_RESULTS_CHUNK_MARKER,
  liftingResultsStorageKey,
  meetIdOfStorageKey,
  packageStorageKey,
  scheduleStorageKey,
  sessionAthletesKeyPrefix,
} from './offline-storage-keys';
import { removeAllStored } from './storage-batches';
import { historyExclusiveToRosterPruned } from './athlete-history-clears';

type MeetClearOptions = {
  storageKeys?: readonly string[];
  pruneHistory?: boolean;
  downloadsForgotten?: boolean;
};

function leftoverMeetKeys(meet: MeetName, storageKeys: readonly string[]): string[] {
  const sessionAthletesPrefix = sessionAthletesKeyPrefix(meet);
  const chunkPrefix = `${liftingResultsStorageKey(meet)}${LIFTING_RESULTS_CHUNK_MARKER}`;
  return storageKeys.filter((key) => key.startsWith(sessionAthletesPrefix) || key.startsWith(chunkPrefix));
}

const rosterNamesToPrune = (meet: MeetName) =>
  storedAthletes(meet).pipe(
    Effect.map((athletes) => athletes.map(({ name }) => name)),
    Effect.catch(loggedAs<string[]>([], "Kept a cleared meet's athlete histories; its roster could not be read:")),
  );

const meetDataRemoved = Effect.fnUntraced(function* (meet: MeetName, options: MeetClearOptions) {
  yield* packageEtagCleared(meet);
  yield* meetYearBestsForgotten(meet);
  const rosterNames = options.pruneHistory === false ? [] : yield* rosterNamesToPrune(meet);
  if (!options.downloadsForgotten) yield* downloadForgotten(meet);
  yield* removeStored(scheduleStorageKey(meet));
  yield* removeStored(athletesStorageKey(meet));
  yield* liftingResultsCleared(liftingResultsStorageKey(meet));
  const keys = options.storageKeys ?? (yield* allStorageKeys);
  yield* removeAllStored(yield* decoding(() => leftoverMeetKeys(meet, keys)));
  yield* removeStored(packageStorageKey(meet));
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

  const tallies = yield* Effect.forEach(meetIds, (meetId) =>
    meetDataCleared(meetId, { storageKeys, pruneHistory: false, downloadsForgotten: true }).pipe(
      tallied('Error clearing meet data during clear-all:'),
    ),
  );
  return totalTally(tallies);
});

export const everyMeetCleared = inTurn(runHistoryClear, allMeetDataCleared).pipe(Effect.catch(loggedAs({ failed: 1 }, 'Error clearing all meet data:')));

export function clearAllMeetData(): Promise<ClearTally> {
  return promised(everyMeetCleared);
}

const implicitMeetsCleared = Effect.fnUntraced(function* (exceptMeet: MeetName | undefined, skip: (meet: MeetName) => boolean) {
  const { meetIds, storageKeys } = yield* storedMeets();
  const explicitlyDownloaded = yield* readableDownloadedMeetIds;
  for (const meetId of meetIds) {
    if (meetId === exceptMeet || explicitlyDownloaded.has(meetId) || skip(meetId)) continue;
    yield* meetDataCleared(meetId, { storageKeys }).pipe(bugsAsFailures, Effect.catch(logged('Error clearing implicit meet:')));
  }
});

export const implicitMeetDataCleared = (exceptMeet?: MeetName, options?: { skip?: (meet: MeetName) => boolean }) =>
  implicitMeetsCleared(exceptMeet, options?.skip ?? (() => false)).pipe(Effect.catch(logged('Error clearing implicit meet data:')));
