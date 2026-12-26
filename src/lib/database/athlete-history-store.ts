import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';

import type { AthleteMeetResult } from '@/data/types/athletes';
import { normalizeAthleteName, uniqueAthleteNames } from '@/lib/athletes';
import { decoding, logged, loggedAs, storage } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { liftingResultsStored, storedHistories, storedLiftingResults, type LiftingResultsWrite } from './lifting-results-blob';
import { getAthleteHistoryKey, legacyAthleteKeyName, liftingResultsStorageKey } from './offline-storage-keys';
import { STORAGE_READ_BATCH_SIZE } from './storage-batches';
import { offlineStore } from './offline-store-index';

export type AthleteHistoryEntry = {
  name: string;
  results: AthleteMeetResult[];
};

export function athleteHistoriesSaved(entries: readonly AthleteHistoryEntry[]) {
  const writesByKey = new Map<string, LiftingResultsWrite>();
  for (const entry of entries) {
    const normalized = normalizeAthleteName(entry.name);
    if (normalized.length === 0) continue;
    const key = getAthleteHistoryKey(normalized);
    writesByKey.set(key, { key, results: entry.results });
  }
  return liftingResultsStored(Array.from(writesByKey.values())).pipe(Effect.tapError(logged('Error saving athlete history:')));
}

const storedKeysAmong = Effect.fnUntraced(function* (keys: string[]) {
  if (keys.length === 0) return new Set<string>();
  const entries = yield* storage(() => AsyncStorage.getMany(keys));
  return new Set(keys.filter((key) => entries[key]));
});

export const namesWithoutHistory = Effect.fnUntraced(function* (athleteNames: readonly string[]) {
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

type MeetRowsMatch = { rows: AthleteMeetResult[]; meetOfEvent: Map<string, string> };

function addMatchingRows(matchesByName: ReadonlyMap<string, MeetRowsMatch>, meetId: string, meetResults: readonly AthleteMeetResult[]): void {
  for (const result of meetResults) {
    const match = matchesByName.get(normalizeAthleteName(result.name));
    if (!match) continue;
    const event = JSON.stringify([`${result.event_id || result.meet}`, result.date]);
    const newestCopy = match.meetOfEvent.get(event) ?? meetId;
    if (newestCopy !== meetId) continue;
    match.meetOfEvent.set(event, meetId);
    match.rows.push(result);
  }
}

const newestFirst = (rows: readonly AthleteMeetResult[]) => [...rows].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));

const resultsFromSavedMeets = Effect.fnUntraced(function* (athleteNames: readonly string[]) {
  const matchesByName = new Map<string, MeetRowsMatch>();
  for (const name of athleteNames) matchesByName.set(normalizeAthleteName(name), { rows: [], meetOfEvent: new Map() });

  const store = yield* offlineStore;
  const wanted = new Set(matchesByName.keys());
  const newestResultsFirst = Object.entries(store.meets).sort(([, a], [, b]) => (b.resultsSavedAt ?? 0) - (a.resultsSavedAt ?? 0) || b.lastSyncTime - a.lastSyncTime);
  for (const [meetId] of newestResultsFirst) {
    const meetResults = yield* storedLiftingResults(liftingResultsStorageKey(meetId), wanted);
    yield* decoding(() => addMatchingRows(matchesByName, meetId, meetResults));
  }
  return yield* decoding(() =>
    athleteNames.map((name) => [name, newestFirst(matchesByName.get(normalizeAthleteName(name))?.rows ?? [])] as const),
  );
});

const RESULTS_UNREADABLE = 'Error getting cached lifting results for athlete:';

export const cachedResults = Effect.fnUntraced(function* (athleteNames: readonly string[]) {
  const byName: Record<string, AthleteMeetResult[]> = {};
  const withoutHistory: string[] = [];
  const named = Array.from(new Set(athleteNames), (name) => ({ name, key: getAthleteHistoryKey(normalizeAthleteName(name)) }));
  const histories = yield* storedHistories([...new Set(named.map(({ key }) => key))], RESULTS_UNREADABLE);
  for (const { name: athleteName, key } of named) {
    let history = histories.get(key);
    const legacyName = history?.length === 0 && legacyAthleteKeyName(athleteName);
    if (legacyName) history = yield* storedLiftingResults(getAthleteHistoryKey(legacyName)).pipe(Effect.catch(loggedAs(null, RESULTS_UNREADABLE)));
    byName[athleteName] = history ?? [];
    if (history?.length === 0) withoutHistory.push(athleteName);
  }
  if (withoutHistory.length === 0) return byName;

  const fromMeets = yield* resultsFromSavedMeets(withoutHistory).pipe(Effect.catch(loggedAs([], RESULTS_UNREADABLE)));
  for (const [athleteName, results] of fromMeets) byName[athleteName] = results;
  return byName;
});

export function getAllCachedLiftingResultsForAthletes(athleteNames: string[]): Promise<Record<string, AthleteMeetResult[]>> {
  return promised(cachedResults(athleteNames));
}

export const cachedAthleteResults = (athleteName: string) =>
  cachedResults([athleteName]).pipe(Effect.map((byName) => byName[athleteName] ?? []));
