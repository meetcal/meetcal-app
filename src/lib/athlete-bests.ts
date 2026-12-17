import { AthleteBests, AthleteMeetResult } from "@/data/types/athletes";
import { MeetName } from "@/data/types/meet";
import { normalizeAthleteName, uniqueAthleteNames } from "@/lib/athletes";
import { getAllCachedLiftingResultsForAthletes } from "@/lib/database/athlete-history-store";
import { getStoredAthleteBestsForNames, hasAnyAthleteBest, type StoredAthleteBests } from "@/lib/database/athlete-bests-store";
import { isNetworkAvailable } from "@/lib/networkUtils";
import {
  deriveDownloadedBests,
  emptyBests,
  lookUpAthleteBests,
} from "@/lib/year-bests";

const bestsBatchInFlight = new Map<string, Promise<Record<string, AthleteBests>>>();

async function loadCachedBestsForNames(
  names: string[],
): Promise<Record<string, AthleteBests>> {
  const bestsByName: Record<string, AthleteBests> = {};

  let cachedResultsByName: Record<string, AthleteMeetResult[]> = {};
  try {
    cachedResultsByName = await getAllCachedLiftingResultsForAthletes(names);
  } catch {}

  for (const name of names) {
    bestsByName[name] = deriveDownloadedBests(cachedResultsByName[name] ?? []);
  }

  return bestsByName;
}

async function loadStoredBests(names: string[]): Promise<{
  bestsByName: Record<string, AthleteBests>;
  namesNeedingLookup: string[];
  storedByName: Record<string, StoredAthleteBests>;
}> {
  const uniqueNames = uniqueAthleteNames(names);
  const bestsByName: Record<string, AthleteBests> = {};

  uniqueNames.forEach((name) => {
    bestsByName[name] = emptyBests();
  });

  if (uniqueNames.length === 0) {
    return { bestsByName, namesNeedingLookup: [], storedByName: {} };
  }

  const storedByName = await getStoredAthleteBestsForNames(uniqueNames);
  uniqueNames.forEach((name) => {
    const stored = storedByName[name];
    if (stored) {
      bestsByName[name] = stored.bests;
    }
  });

  return {
    bestsByName,
    namesNeedingLookup: uniqueNames.filter((name) => !storedByName[name]?.isFresh),
    storedByName,
  };
}

async function loadFallbackBests(
  names: string[],
  storedByName: Record<string, StoredAthleteBests>,
): Promise<Record<string, AthleteBests>> {
  const derived = await loadCachedBestsForNames(names);
  const bestsByName: Record<string, AthleteBests> = {};
  for (const name of names) {
    const stored = storedByName[name]?.bests;
    bestsByName[name] =
      stored && hasAnyAthleteBest(stored) ? stored : (derived[name] ?? emptyBests());
  }
  return bestsByName;
}

function createBatchKey(names: string[], meetId: MeetName): string {
  const normalizedNames = names.map(normalizeAthleteName).sort();
  return `${meetId}:${normalizedNames.join("|")}`;
}

export async function getAthleteBestsBatch(
  names: string[],
  meetId: MeetName,
): Promise<Record<string, AthleteBests>> {
  const key = createBatchKey(names, meetId);
  const inFlight = bestsBatchInFlight.get(key);
  if (inFlight) return inFlight;

  const request = getAthleteBestsBatchUncached(names).finally(() => {
    bestsBatchInFlight.delete(key);
  });
  bestsBatchInFlight.set(key, request);
  return request;
}

export async function getCachedAthleteBestsBatch(
  names: string[],
): Promise<Record<string, AthleteBests>> {
  const { bestsByName } = await loadStoredBests(names);
  return bestsByName;
}

async function getAthleteBestsBatchUncached(
  names: string[],
): Promise<Record<string, AthleteBests>> {
  const { bestsByName, namesNeedingLookup, storedByName } = await loadStoredBests(names);
  if (namesNeedingLookup.length === 0) {
    return bestsByName;
  }

  const hasNetwork = await isNetworkAvailable();
  if (!hasNetwork) {
    Object.assign(bestsByName, await loadFallbackBests(namesNeedingLookup, storedByName));
    return bestsByName;
  }

  let lookup: Awaited<ReturnType<typeof lookUpAthleteBests>>;
  try {
    lookup = await lookUpAthleteBests(namesNeedingLookup);
  } catch {
    Object.assign(bestsByName, await loadFallbackBests(namesNeedingLookup, storedByName));
    return bestsByName;
  }

  Object.assign(bestsByName, lookup.answered);
  if (lookup.unanswered.length > 0) {
    Object.assign(bestsByName, await loadFallbackBests(lookup.unanswered, storedByName));
  }
  return bestsByName;
}
