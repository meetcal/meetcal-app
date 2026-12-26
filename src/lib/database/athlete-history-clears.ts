import * as Effect from 'effect/Effect';

import { inTurn } from '@/lib/data/write-chain';
import { allStorageKeys, loggedAs, tallied, type ClearTally } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { forgetBests } from './athlete-bests-store';
import { allPackageEtagsCleared } from './package-etags';
import { historyStateForgotten } from './history-download-state';
import { yearBestsForgotten } from './package-bests-snapshot';
import { runHistoryClear } from './offline-clears';
import { normalizeAthleteName } from '@/lib/athletes';
import { ATHLETE_BESTS_KEY_PREFIX, ATHLETE_HISTORY_KEY_PREFIX, ATHLETES_KEY_PREFIX, BESTS_MEMBER_MARKER, LIFTING_RESULTS_CHUNK_MARKER, PACKAGE_KEY_PREFIX } from './offline-storage-keys';
import { removeAllStored } from './storage-batches';
import { offlineStore, type OfflineStore } from './offline-store-index';
import { readableAthletes } from './meet-data-reads';

function athleteNameOfStorageKey(key: string): string | null {
  const prefix = key.startsWith(ATHLETE_HISTORY_KEY_PREFIX)
    ? ATHLETE_HISTORY_KEY_PREFIX
    : key.startsWith(ATHLETE_BESTS_KEY_PREFIX)
      ? ATHLETE_BESTS_KEY_PREFIX
      : null;
  if (!prefix) return null;
  const rest = key.slice(prefix.length);
  const suffixAt = rest.indexOf(prefix === ATHLETE_BESTS_KEY_PREFIX ? BESTS_MEMBER_MARKER : LIFTING_RESULTS_CHUNK_MARKER);
  return normalizeAthleteName(suffixAt === -1 ? rest : rest.slice(0, suffixAt));
}

function athleteNamesWithStoredDataInListing(storageKeys: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const key of storageKeys) {
    const name = athleteNameOfStorageKey(key);
    if (name) names.add(name);
  }
  return names;
}

const athletesRemoved = Effect.fnUntraced(function* (storageKeys: readonly string[], normalizedNames: ReadonlySet<string>) {
  if (normalizedNames.size === 0) return 0;
  const keys = storageKeys.filter((key) => {
    const name = athleteNameOfStorageKey(key);
    return name !== null && normalizedNames.has(name);
  });
  yield* removeAllStored(keys);
  forgetBests(normalizedNames);
  return keys.length;
});

const meetsWithRosters = (store: OfflineStore, storageKeys: readonly string[]) =>
  new Set([
    ...Object.keys(store.meets),
    ...storageKeys.filter((key) => key.startsWith(PACKAGE_KEY_PREFIX)).map((key) => key.slice(PACKAGE_KEY_PREFIX.length)),
    ...storageKeys.filter((key) => key.startsWith(ATHLETES_KEY_PREFIX)).map((key) => key.slice(ATHLETES_KEY_PREFIX.length)),
  ]);

const remainingRosterNames = Effect.fnUntraced(function* (
  store: OfflineStore,
  storageKeys: readonly string[],
  exceptMeet?: string,
) {
  const names = new Set<string>();
  for (const meetId of meetsWithRosters(store, storageKeys)) {
    if (meetId === exceptMeet) continue;
    for (const athlete of yield* readableAthletes(meetId)) {
      const normalized = normalizeAthleteName(athlete.name);
      if (normalized) names.add(normalized);
    }
  }
  return names;
});

export const historyExclusiveToRosterPruned = Effect.fnUntraced(function* (
  meet: string,
  rosterNames: readonly string[],
  store: OfflineStore,
  storageKeys: readonly string[],
) {
  const withStoredData = athleteNamesWithStoredDataInListing(storageKeys);
  const candidates = new Set<string>();
  for (const name of rosterNames) {
    const normalized = normalizeAthleteName(name);
    if (normalized && withStoredData.has(normalized)) candidates.add(normalized);
  }
  if (candidates.size === 0) return 0;

  const shared = yield* remainingRosterNames(store, storageKeys, meet).pipe(
    Effect.catch(loggedAs(null, "Kept a cleared meet's athlete histories; another meet's roster could not be read:")),
  );
  if (!shared) return 0;
  const exclusive = new Set<string>();
  for (const name of candidates) {
    if (!shared.has(name)) exclusive.add(name);
  }
  return yield* athletesRemoved(storageKeys, exclusive);
});

const orphansPruned = Effect.fnUntraced(function* (keepNames: readonly string[]) {
  const storageKeys = yield* allStorageKeys;
  const withStoredData = athleteNamesWithStoredDataInListing(storageKeys);
  if (withStoredData.size === 0) return 0;

  const keep = yield* remainingRosterNames(yield* offlineStore, storageKeys);
  for (const name of keepNames) {
    const normalized = normalizeAthleteName(name);
    if (normalized) keep.add(normalized);
  }
  const orphaned = new Set<string>();
  for (const name of withStoredData) {
    if (!keep.has(name)) orphaned.add(name);
  }
  return yield* athletesRemoved(storageKeys, orphaned);
});

export const orphanedHistoryPruned = (options?: { keepNames?: readonly string[] }) =>
  orphansPruned(options?.keepNames ?? []).pipe(Effect.catch(loggedAs(0, 'Error pruning orphaned athlete history:')));

const allHistoryRemoved = Effect.gen(function* () {
  const keys = yield* allStorageKeys;
  const athleteHistoryKeys = keys.filter(
    (k) => k.startsWith(ATHLETE_HISTORY_KEY_PREFIX) || k.startsWith(ATHLETE_BESTS_KEY_PREFIX),
  );
  const removals = yield* Effect.all([removeAllStored(athleteHistoryKeys), allPackageEtagsCleared, historyStateForgotten, yearBestsForgotten], {
    concurrency: 'unbounded',
    mode: 'result',
  });
  forgetBests();
  for (const removal of removals) yield* Effect.fromResult(removal);
});

export const allAthleteHistoryCleared = inTurn(runHistoryClear, allHistoryRemoved).pipe(tallied('Error clearing athlete history:'));

export function clearAllAthleteHistory(): Promise<ClearTally> {
  return promised(allAthleteHistoryCleared);
}
