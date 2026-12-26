import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";

import type { AthleteBests } from "@/data/types/athletes";
import { SMALL_ROWS_NAMES_CHUNK_SIZE, yearBestsOf } from "@/lib/api/results-api";
import { rowsForRequest } from "@/lib/athlete-results-route";
import { bestsKey, type BestsOwner, uniqueAthleteNames, uniqueBestsOwners } from "@/lib/athletes";
import {
  athleteBestsSaved,
  hasAnyAthleteBest,
  recallBests,
  rememberBests,
  type SavedBests,
  storedAthleteBests,
  type StoredAthleteBests,
} from "@/lib/database/athlete-bests-store";
import { cachedResults } from "@/lib/database/athlete-history-store";
import { logged } from "@/lib/device-storage";
import { bugsAsFailures, bugsReported } from "@/lib/effects";
import { bestWeights, deriveDownloadedBests, emptyBests } from "@/lib/year-bests";
import { getHistoryCutoffDate, YEAR_BESTS_YEARS } from "@/utils/dateTime";

const JOINABLE_LOOKUP_MAX_NAMES = SMALL_ROWS_NAMES_CHUNK_SIZE;

export type BestsByAthlete = Record<string, AthleteBests>;

const joinableLookups = new Map<string, Lookup>();

function usableBests(entry: StoredAthleteBests | undefined) {
  return entry?.legacy ? undefined : entry?.bests;
}

const lookedUp = Effect.fnUntraced(function* (athletes: readonly BestsOwner[]) {
  const rows = yield* yearBestsOf(athletes, getHistoryCutoffDate(YEAR_BESTS_YEARS), { latestWhenEmpty: true });
  const answered: BestsByAthlete = {};
  const saved: SavedBests[] = [];
  const fetchedAt = Date.now();
  for (const owner of athletes) {
    const row = rows[bestsKey(owner)];
    if (!row) continue;
    const bests = bestWeights(row.bestSnatch, row.bestCJ, row.bestTotal);
    answered[bestsKey(owner)] = bests;
    saved.push({ owner, bests, ...(row.own ? { own: true } : {}) });
    rememberBests(owner, bests, fetchedAt);
  }
  yield* athleteBestsSaved(saved, "lookup").pipe(bugsAsFailures, Effect.catch(logged("Could not store athlete bests:", "warn")));
  return answered;
}, bugsReported("Asking for athlete bests hit a bug"));

type Lookup = Fiber.Fiber<BestsByAthlete, Effect.Error<ReturnType<typeof lookedUp>>>;

const lookupStarted = Effect.fnUntraced(function* (athletes: readonly BestsOwner[]) {
  const lookup: Lookup = yield* Effect.forkDetach(lookedUp(athletes), { startImmediately: true });
  if (athletes.length > JOINABLE_LOOKUP_MAX_NAMES) return lookup;
  for (const owner of athletes) joinableLookups.set(bestsKey(owner), lookup);
  lookup.addObserver(() => {
    for (const owner of athletes) joinableLookups.delete(bestsKey(owner));
  });
  return lookup;
});

const lookupsFor = Effect.fnUntraced(function* (athletes: readonly BestsOwner[]) {
  const lookups = new Map<Lookup, BestsOwner[]>();
  const unasked: BestsOwner[] = [];
  for (const owner of athletes) {
    const running = joinableLookups.get(bestsKey(owner));
    if (running) lookups.set(running, [...(lookups.get(running) ?? []), owner]);
    else unasked.push(owner);
  }
  if (unasked.length > 0) lookups.set(yield* lookupStarted(unasked), unasked);
  return Array.from(lookups);
});

const downloadedBests = (athletes: readonly BestsOwner[]) =>
  cachedResults(uniqueAthleteNames(athletes)).pipe(
    Effect.map((history) => {
      const bests: BestsByAthlete = {};
      for (const owner of athletes) {
        const rows = history[owner.name] ?? [];
        if (rows.length === 0) continue;
        bests[bestsKey(owner)] = deriveDownloadedBests(rowsForRequest(rows, { name: owner.name, membership: owner.memberId }));
      }
      return bests;
    }),
    bugsReported("Reading downloaded athlete bests hit a bug"),
    Effect.catch(() => Effect.succeed<BestsByAthlete>({})),
  );

const fallbackBests = Effect.fnUntraced(function* (athletes: readonly BestsOwner[], stored: Record<string, StoredAthleteBests>) {
  const bests: BestsByAthlete = {};
  const withoutStored: BestsOwner[] = [];
  for (const owner of athletes) {
    const key = bestsKey(owner);
    const stale = usableBests(stored[key]);
    if (stale && hasAnyAthleteBest(stale)) bests[key] = stale;
    else withoutStored.push(owner);
  }
  return withoutStored.length === 0 ? bests : { ...bests, ...(yield* downloadedBests(withoutStored)) };
});

export const storedBestsFor = Effect.fnUntraced(function* (athletes: readonly BestsOwner[]) {
  const owners = uniqueBestsOwners(athletes);
  const stored = yield* storedAthleteBests(owners);
  return Object.fromEntries(owners.map(bestsKey).map((key) => [key, usableBests(stored[key]) ?? emptyBests()])) satisfies BestsByAthlete;
});

export const bestsLoaded = Effect.fnUntraced(function* <R = never>(
  athletes: readonly BestsOwner[],
  onDownloaded?: (bests: BestsByAthlete) => Effect.Effect<void, never, R>,
) {
  const bests: BestsByAthlete = {};
  const keepRemembered = (owner: BestsOwner): boolean => {
    const remembered = recallBests(owner);
    if (remembered) bests[bestsKey(owner)] = remembered;
    return remembered !== null;
  };

  const notRemembered = uniqueBestsOwners(athletes).filter((owner) => !keepRemembered(owner));
  if (notRemembered.length === 0) return bests;

  const stored = yield* storedAthleteBests(notRemembered);
  const needingLookup = notRemembered.filter((owner) => {
    const entry = stored[bestsKey(owner)];
    if (entry?.isFresh) rememberBests(owner, entry.bests, entry.fetchedAt);
    return !keepRemembered(owner);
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
  const notAnswered: BestsOwner[] = [];
  for (const [lookup, asked] of lookups) {
    const answer = yield* Effect.result(Fiber.join(lookup));
    if (Result.isFailure(answer)) failures.push(answer.failure);
    for (const owner of asked) {
      const found = Result.isSuccess(answer) ? answer.success[bestsKey(owner)] : undefined;
      if (found) bests[bestsKey(owner)] = found;
      else notAnswered.push(owner);
    }
  }
  isSettled = true;

  if (notAnswered.length > 0) {
    const fallback = yield* downloading ? Fiber.join(downloading) : fallbackBests(notAnswered, stored);
    for (const key of notAnswered.map(bestsKey)) {
      if (fallback[key]) bests[key] = fallback[key];
    }
  }
  const [failure] = failures;
  if (failure && Object.keys(bests).length === 0) return yield* Effect.fail(failure);
  return bests;
}, bugsReported("Loading athlete bests hit a bug"));
