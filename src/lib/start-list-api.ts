import type { AthleteBests } from '@/data/types/athletes';
import { uniqueAthleteNames } from '@/lib/athletes';
import { getAllCachedLiftingResultsForAthlete } from '@/lib/database/athlete-history-store';
import { getStoredAthleteBestsForNames, isAthleteBestsFresh, type StoredAthleteBests } from '@/lib/database/athlete-bests-store';
import {
  deriveDownloadedBests,
  lookUpAthleteBests,
  type AthleteBestsLookup,
} from '@/lib/year-bests';

export type YearBests = { bestSnatch: number; bestCJ: number; bestTotal: number };

export const YEAR_BESTS_CACHE_LIMIT = 2000;

const cache = new Map<string, { bests: YearBests; fetchedAt: number }>();
const inFlight = new Map<string, Promise<YearBests>>();

function cacheBests(name: string, bests: YearBests, fetchedAt: number = Date.now()): void {
  cache.delete(name);
  cache.set(name, { bests, fetchedAt });
  while (cache.size > YEAR_BESTS_CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}

function getCachedBests(name: string): YearBests | null {
  const entry = cache.get(name);
  if (!entry) return null;
  if (isAthleteBestsFresh(toStoredBests(entry.bests), entry.fetchedAt, Date.now())) {
    return entry.bests;
  }
  cache.delete(name);
  return null;
}

const ZERO_BESTS: YearBests = { bestSnatch: 0, bestCJ: 0, bestTotal: 0 };

function hasRealBests(bests: YearBests): boolean {
  return bests.bestSnatch > 0 || bests.bestCJ > 0 || bests.bestTotal > 0;
}

function toStoredBests(bests: YearBests) {
  return {
    snatch_best: bests.bestSnatch > 0 ? bests.bestSnatch : null,
    cj_best: bests.bestCJ > 0 ? bests.bestCJ : null,
    total: bests.bestTotal > 0 ? bests.bestTotal : null,
  };
}

function fromStoredBests(bests: AthleteBests): YearBests {
  return {
    bestSnatch: bests.snatch_best ?? 0,
    bestCJ: bests.cj_best ?? 0,
    bestTotal: bests.total ?? 0,
  };
}

async function getOfflineFallback(athleteName: string): Promise<YearBests> {
  try {
    const results = await getAllCachedLiftingResultsForAthlete(athleteName);
    return fromStoredBests(deriveDownloadedBests(results));
  } catch {
    return ZERO_BESTS;
  }
}

function staleRealBests(stored: StoredAthleteBests | undefined): YearBests | null {
  if (!stored) return null;
  const bests = fromStoredBests(stored.bests);
  return hasRealBests(bests) ? bests : null;
}

const lookupsInFlight = new Map<
  string,
  { lookup: Promise<AthleteBestsLookup>; stored: StoredAthleteBests | undefined }
>();

const JOINABLE_LOOKUP_MAX_NAMES = 100;

async function settleFromLookup(
  athleteName: string,
  stored: StoredAthleteBests | undefined,
  lookup: Promise<AthleteBestsLookup>,
): Promise<YearBests> {
  let result: AthleteBestsLookup;
  try {
    result = await lookup;
  } catch {
    return staleRealBests(stored) ?? (await getOfflineFallback(athleteName));
  }
  const answer = result.answered[athleteName];
  if (!answer) {
    return staleRealBests(stored) ?? ZERO_BESTS;
  }
  const bests = fromStoredBests(answer);
  cacheBests(athleteName, bests);
  return bests;
}

export async function getLastYearBests(athleteName: string): Promise<YearBests> {
  const cached = getCachedBests(athleteName);
  if (cached != null) return cached;
  const active = inFlight.get(athleteName);
  if (active) return active;
  const batch = lookupsInFlight.get(athleteName);
  if (batch) return settleFromLookup(athleteName, batch.stored, batch.lookup);

  const request = getLastYearBestsUncached(athleteName).finally(() => {
    inFlight.delete(athleteName);
  });
  inFlight.set(athleteName, request);
  return request;
}

async function getLastYearBestsUncached(athleteName: string): Promise<YearBests> {
  const stored = (await getStoredAthleteBestsForNames([athleteName]))[athleteName];
  if (stored?.isFresh) {
    const result = fromStoredBests(stored.bests);
    cacheBests(athleteName, result, stored.fetchedAt);
    return result;
  }
  return settleFromLookup(athleteName, stored, lookUpAthleteBests([athleteName]));
}

export async function getLastYearBestsBatch(names: string[]): Promise<Record<string, YearBests>> {
  const uniqueNames = uniqueAthleteNames(names);
  const byName: Record<string, YearBests> = {};

  uniqueNames.forEach((name) => {
    const cached = getCachedBests(name);
    if (cached) {
      byName[name] = cached;
    }
  });

  const missingMemory = uniqueNames.filter((name) => byName[name] == null);
  const stored: Record<string, StoredAthleteBests> =
    missingMemory.length > 0 ? await getStoredAthleteBestsForNames(missingMemory) : {};
  const staleByName: Record<string, YearBests> = {};
  missingMemory.forEach((name) => {
    const entry = stored[name];
    if (!entry) return;
    if (entry.isFresh) {
      const result = fromStoredBests(entry.bests);
      cacheBests(name, result, entry.fetchedAt);
      byName[name] = result;
      return;
    }
    const stale = staleRealBests(entry);
    if (stale) staleByName[name] = stale;
  });

  const joined = new Map<string, Promise<YearBests>>();
  const missing = uniqueNames.filter((name) => {
    if (byName[name] != null) return false;
    const single = inFlight.get(name);
    if (single) {
      joined.set(name, single);
      return false;
    }
    const batch = lookupsInFlight.get(name);
    if (batch) {
      joined.set(name, settleFromLookup(name, batch.stored, batch.lookup));
      return false;
    }
    return true;
  });
  const settleJoined = async () => {
    for (const [name, pending] of joined) {
      try {
        byName[name] = await pending;
      } catch {
      }
    }
  };
  if (missing.length === 0) {
    await settleJoined();
    return byName;
  }

  const lookup = lookUpAthleteBests(missing);
  if (missing.length <= JOINABLE_LOOKUP_MAX_NAMES) {
    missing.forEach((name) => lookupsInFlight.set(name, { lookup, stored: stored[name] }));
    const forget = () => {
      missing.forEach((name) => {
        if (lookupsInFlight.get(name)?.lookup === lookup) lookupsInFlight.delete(name);
      });
    };
    lookup.then(forget, forget);
  }

  let result: AthleteBestsLookup;
  try {
    result = await lookup;
  } catch (error) {
    await settleJoined();
    if (!missing.some((name) => staleByName[name])) throw error;
    missing.forEach((name) => {
      const stale = staleByName[name];
      if (stale) byName[name] = stale;
    });
    return byName;
  }
  await settleJoined();

  missing.forEach((name) => {
    const answer = result.answered[name];
    if (!answer) {
      byName[name] = staleByName[name] ?? ZERO_BESTS;
      return;
    }
    const bests = fromStoredBests(answer);
    byName[name] = bests;
    cacheBests(name, bests);
  });
  return byName;
}

export function preloadYearBests(names: string[]): void {
  getLastYearBestsBatch(names).catch(() => {});
}
