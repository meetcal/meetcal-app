import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import type { AthleteMeetResult } from '@/data/types/athletes';
import { normalizeAthleteName, uniqueAthleteNames } from '@/lib/athletes';
import { logged, storage } from '@/lib/device-storage';
import { caught, promised, type Caught } from '@/lib/effects';
import { liftingResultsStored, storedLiftingResults, type LiftingResultsWrite } from './lifting-results-blob';
import { getAthleteHistoryKey, legacyAthleteKeyName, liftingResultsStorageKey } from './offline-storage-keys';
import { STORAGE_READ_BATCH_SIZE } from './storage-batches';
import { offlineStore } from './offline-store-index';

class MeetRowsUnreadable extends Data.TaggedError('MeetRowsUnreadable')<Caught> {}

export type AthleteHistoryEntry = {
  name: string;
  results: AthleteMeetResult[];
};

export function saveAthleteHistoryBatch(entries: readonly AthleteHistoryEntry[]): Promise<number> {
  const writesByKey = new Map<string, LiftingResultsWrite>();
  for (const entry of entries) {
    const normalized = normalizeAthleteName(entry.name);
    if (normalized.length === 0) continue;
    const key = getAthleteHistoryKey(normalized);
    writesByKey.set(key, { key, results: entry.results });
  }
  return promised(
    liftingResultsStored(Array.from(writesByKey.values())).pipe(Effect.tapError(logged('Error saving athlete history:'))),
  );
}

const storedKeysAmong = Effect.fnUntraced(function* (keys: string[]) {
  if (keys.length === 0) return new Set<string>();
  const entries = yield* storage(() => AsyncStorage.getMany(keys));
  return new Set(keys.filter((key) => entries[key]));
});

const namesWithoutHistory = Effect.fnUntraced(function* (athleteNames: readonly string[]) {
  const uniqueNames = uniqueAthleteNames(athleteNames);
  const missing: string[] = [];
  for (let offset = 0; offset < uniqueNames.length; offset += STORAGE_READ_BATCH_SIZE) {
    const named = uniqueNames
      .slice(offset, offset + STORAGE_READ_BATCH_SIZE)
      .map((name) => ({ name, key: getAthleteHistoryKey(normalizeAthleteName(name)) }));
    const current = yield* storedKeysAmong(named.map(({ key }) => key));
    const unfound = named
      .filter(({ key }) => !current.has(key))
      .map(({ name }) => ({ name, legacyName: legacyAthleteKeyName(name) }));
    const legacy = yield* storedKeysAmong(unfound.flatMap(({ legacyName }) => (legacyName ? [getAthleteHistoryKey(legacyName)] : [])));
    for (const { name, legacyName } of unfound) {
      if (!legacyName || !legacy.has(getAthleteHistoryKey(legacyName))) missing.push(name);
    }
  }
  return missing;
});

export function findAthleteNamesWithoutHistory(athleteNames: readonly string[]): Promise<string[]> {
  return promised(namesWithoutHistory(athleteNames));
}

const storedHistory = Effect.fnUntraced(function* (athleteName: string) {
  const history = yield* storedLiftingResults(getAthleteHistoryKey(normalizeAthleteName(athleteName)));
  const legacyName = legacyAthleteKeyName(athleteName);
  if (history.length > 0 || !legacyName) return history;
  return yield* storedLiftingResults(getAthleteHistoryKey(legacyName));
});

type MeetRowsMatch = { rows: AthleteMeetResult[]; seen: Set<string>; unidentifiedRows: number };

function addMatchingRows(matchesByName: ReadonlyMap<string, MeetRowsMatch>, meetResults: readonly AthleteMeetResult[]): void {
  for (const result of meetResults) {
    const match = matchesByName.get(normalizeAthleteName(result.name));
    if (!match) continue;
    let dedupeKey = `${result.event_id || result.meet}-${result.date}-${result.name}`;
    if (dedupeKey === 'undefined-undefined-undefined') {
      dedupeKey = `${dedupeKey}-${match.unidentifiedRows}`;
      match.unidentifiedRows += 1;
    }
    if (match.seen.has(dedupeKey)) continue;
    match.seen.add(dedupeKey);
    match.rows.push(result);
  }
}

const newestFirst = (rows: readonly AthleteMeetResult[]) => [...rows].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));

const resultsFromSavedMeets = Effect.fnUntraced(function* (athleteNames: readonly string[]) {
  const matchesByName = new Map<string, MeetRowsMatch>();
  for (const name of athleteNames) matchesByName.set(normalizeAthleteName(name), { rows: [], seen: new Set(), unidentifiedRows: 0 });

  const store = yield* offlineStore;
  for (const meetId of Object.keys(store.meets)) {
    addMatchingRows(matchesByName, yield* storedLiftingResults(liftingResultsStorageKey(meetId)));
  }
  return yield* Effect.try({
    try: () => athleteNames.map((name) => [name, newestFirst(matchesByName.get(normalizeAthleteName(name))?.rows ?? [])] as const),
    catch: (cause) => new MeetRowsUnreadable(caught(cause)),
  });
});

const logUnreadableResults = logged('Error getting cached lifting results for athlete:');

const cachedResults = Effect.fnUntraced(function* (athleteNames: readonly string[]) {
  const byName: Record<string, AthleteMeetResult[]> = {};
  const withoutHistory: string[] = [];
  for (const athleteName of new Set(athleteNames)) {
    const history = yield* storedHistory(athleteName).pipe(
      Effect.catch((failure) => logUnreadableResults(failure).pipe(Effect.as(null))),
    );
    byName[athleteName] = history ?? [];
    if (history?.length === 0) withoutHistory.push(athleteName);
  }
  if (withoutHistory.length === 0) return byName;

  const fromMeets = yield* resultsFromSavedMeets(withoutHistory).pipe(
    Effect.catch((failure) => logUnreadableResults(failure).pipe(Effect.as([]))),
  );
  for (const [athleteName, results] of fromMeets) byName[athleteName] = results;
  return byName;
});

export function getAllCachedLiftingResultsForAthletes(athleteNames: string[]): Promise<Record<string, AthleteMeetResult[]>> {
  return promised(cachedResults(athleteNames));
}

export async function getAllCachedLiftingResultsForAthlete(
  athleteName: string,
): Promise<AthleteMeetResult[]> {
  const byName = await getAllCachedLiftingResultsForAthletes([athleteName]);
  return byName[athleteName] ?? [];
}
