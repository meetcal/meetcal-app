import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";

import type { AthleteBests } from "@/data/types/athletes";
import { SMALL_ROWS_NAMES_CHUNK_SIZE, yearBestsByNames } from "@/lib/api/results-api";
import { uniqueAthleteNames } from "@/lib/athletes";
import {
  athleteBestsSaved,
  hasAnyAthleteBest,
  recallBests,
  rememberBests,
  storedAthleteBests,
  type StoredAthleteBests,
} from "@/lib/database/athlete-bests-store";
import { cachedResults } from "@/lib/database/athlete-history-store";
import { logged } from "@/lib/device-storage";
import { bugsAsFailures, bugsReported } from "@/lib/effects";
import { bestWeights, deriveDownloadedBests, emptyBests } from "@/lib/year-bests";
import { getHistoryCutoffDate, YEAR_BESTS_YEARS } from "@/utils/dateTime";

const JOINABLE_LOOKUP_MAX_NAMES = SMALL_ROWS_NAMES_CHUNK_SIZE;

export type BestsByName = Record<string, AthleteBests>;

const joinableLookups = new Map<string, Lookup>();

function usableBests(entry: StoredAthleteBests | undefined) {
  return entry?.legacy ? undefined : entry?.bests;
}

const lookedUp = Effect.fnUntraced(function* (names: readonly string[]) {
  const rows = yield* yearBestsByNames(names, getHistoryCutoffDate(YEAR_BESTS_YEARS), { latestWhenEmpty: true });
  const answered: BestsByName = {};
  const fetchedAt = Date.now();
  for (const name of names) {
    const row = rows[name];
    if (!row) continue;
    answered[name] = bestWeights(row.bestSnatch, row.bestCJ, row.bestTotal);
    rememberBests(name, answered[name], fetchedAt);
  }
  yield* athleteBestsSaved(answered, "lookup").pipe(bugsAsFailures, Effect.catch(logged("Could not store athlete bests:", "warn")));
  return answered;
}, bugsReported("Asking for athlete bests hit a bug"));

type Lookup = Fiber.Fiber<BestsByName, Effect.Error<ReturnType<typeof lookedUp>>>;

const lookupStarted = Effect.fnUntraced(function* (names: readonly string[]) {
  const lookup: Lookup = yield* Effect.forkDetach(lookedUp(names), { startImmediately: true });
  if (names.length > JOINABLE_LOOKUP_MAX_NAMES) return lookup;
  for (const name of names) joinableLookups.set(name, lookup);
  lookup.addObserver(() => {
    for (const name of names) joinableLookups.delete(name);
  });
  return lookup;
});

const lookupsFor = Effect.fnUntraced(function* (names: readonly string[]) {
  const lookups = new Map<Lookup, string[]>();
  const unasked: string[] = [];
  for (const name of names) {
    const running = joinableLookups.get(name);
    if (running) lookups.set(running, [...(lookups.get(running) ?? []), name]);
    else unasked.push(name);
  }
  if (unasked.length > 0) lookups.set(yield* lookupStarted(unasked), unasked);
  return Array.from(lookups);
});

const downloadedBests = (names: readonly string[]) =>
  cachedResults(names).pipe(
    Effect.map((history) => {
      const bests: BestsByName = {};
      for (const name of names) {
        const rows = history[name] ?? [];
        if (rows.length > 0) bests[name] = deriveDownloadedBests(rows);
      }
      return bests;
    }),
    bugsReported("Reading downloaded athlete bests hit a bug"),
    Effect.catch(() => Effect.succeed<BestsByName>({})),
  );

const fallbackBests = Effect.fnUntraced(function* (names: readonly string[], stored: Record<string, StoredAthleteBests>) {
  const bests: BestsByName = {};
  const withoutStored: string[] = [];
  for (const name of names) {
    const stale = usableBests(stored[name]);
    if (stale && hasAnyAthleteBest(stale)) bests[name] = stale;
    else withoutStored.push(name);
  }
  return withoutStored.length === 0 ? bests : { ...bests, ...(yield* downloadedBests(withoutStored)) };
});

export const storedBestsFor = Effect.fnUntraced(function* (names: readonly string[]) {
  const uniqueNames = uniqueAthleteNames(names);
  const stored = yield* storedAthleteBests(uniqueNames);
  return Object.fromEntries(uniqueNames.map((name) => [name, usableBests(stored[name]) ?? emptyBests()])) satisfies BestsByName;
});

export const bestsLoaded = Effect.fnUntraced(function* <R = never>(
  names: readonly string[],
  onDownloaded?: (bests: BestsByName) => Effect.Effect<void, never, R>,
) {
  const bests: BestsByName = {};
  const keepRemembered = (name: string): boolean => {
    const remembered = recallBests(name);
    if (remembered) bests[name] = remembered;
    return remembered !== null;
  };

  const notRemembered = uniqueAthleteNames(names).filter((name) => !keepRemembered(name));
  if (notRemembered.length === 0) return bests;

  const stored = yield* storedAthleteBests(notRemembered);
  const needingLookup = notRemembered.filter((name) => {
    const entry = stored[name];
    if (entry?.isFresh) rememberBests(name, entry.bests, entry.fetchedAt);
    return !keepRemembered(name);
  });
  if (needingLookup.length === 0) return bests;

  const lookups = yield* lookupsFor(needingLookup);
  let isSettled = false;
  const downloading =
    onDownloaded &&
    (yield* fallbackBests(needingLookup, stored).pipe(
      Effect.tap((found) => (isSettled ? Effect.void : onDownloaded(found))),
      Effect.forkChild({ startImmediately: true }),
    ));
  const failures: Effect.Error<ReturnType<typeof lookedUp>>[] = [];
  const notAnswered: string[] = [];
  for (const [lookup, asked] of lookups) {
    const answer = yield* Effect.result(Fiber.join(lookup));
    if (Result.isFailure(answer)) failures.push(answer.failure);
    for (const name of asked) {
      const found = Result.isSuccess(answer) ? answer.success[name] : undefined;
      if (found) bests[name] = found;
      else notAnswered.push(name);
    }
  }
  isSettled = true;

  if (notAnswered.length > 0) {
    const fallback = yield* downloading ? Fiber.join(downloading) : fallbackBests(notAnswered, stored);
    for (const name of notAnswered) {
      if (fallback[name]) bests[name] = fallback[name];
    }
  }
  const [failure] = failures;
  if (failure && Object.keys(bests).length === 0) return yield* Effect.fail(failure);
  return bests;
}, bugsReported("Loading athlete bests hit a bug"));
