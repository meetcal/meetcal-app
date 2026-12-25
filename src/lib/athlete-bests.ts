import type { AthleteBests, AthleteMeetResult } from "@/data/types/athletes";
import { fetchApiYearBestsByNames, SMALL_ROWS_NAMES_CHUNK_SIZE } from "@/lib/api/results-api";
import { uniqueAthleteNames } from "@/lib/athletes";
import { setWithinLimit } from "@/lib/bounded-map";
import {
  getStoredAthleteBestsForNames,
  hasAnyAthleteBest,
  isAthleteBestsFresh,
  saveAthleteBestsBatch,
  type StoredAthleteBests,
} from "@/lib/database/athlete-bests-store";
import { getAllCachedLiftingResultsForAthletes } from "@/lib/database/athlete-history-store";
import { deriveDownloadedBests, emptyBests } from "@/lib/year-bests";
import { getHistoryCutoffDate, YEAR_BESTS_YEARS } from "@/utils/dateTime";

const ATHLETE_BESTS_MEMORY_LIMIT = 2000;

const JOINABLE_LOOKUP_MAX_NAMES = SMALL_ROWS_NAMES_CHUNK_SIZE;

type BestsByName = Record<string, AthleteBests>;

const memory = new Map<string, { bests: AthleteBests; fetchedAt: number }>();
const joinableLookups = new Map<string, Promise<BestsByName>>();

function remember(name: string, bests: AthleteBests, fetchedAt: number): void {
  setWithinLimit(memory, name, { bests, fetchedAt }, ATHLETE_BESTS_MEMORY_LIMIT);
}

function recall(name: string): AthleteBests | null {
  const entry = memory.get(name);
  if (!entry) return null;
  if (isAthleteBestsFresh(entry.bests, entry.fetchedAt, Date.now())) return entry.bests;
  memory.delete(name);
  return null;
}

function fromApiBests(row: { bestSnatch: number; bestCJ: number; bestTotal: number }): AthleteBests {
  return {
    snatch_best: row.bestSnatch > 0 ? row.bestSnatch : null,
    cj_best: row.bestCJ > 0 ? row.bestCJ : null,
    total: row.bestTotal > 0 ? row.bestTotal : null,
  };
}

async function lookUpAthleteBests(names: string[]): Promise<BestsByName> {
  const rows = await fetchApiYearBestsByNames(names, getHistoryCutoffDate(YEAR_BESTS_YEARS), {
    latestWhenEmpty: true,
  });
  const answered: BestsByName = {};
  const fetchedAt = Date.now();
  for (const name of names) {
    const row = rows[name];
    if (!row) continue;
    answered[name] = fromApiBests(row);
    remember(name, answered[name], fetchedAt);
  }
  if (Object.keys(answered).length > 0) {
    try {
      await saveAthleteBestsBatch(answered);
    } catch (error) {
      console.warn("Could not store athlete bests:", error);
    }
  }
  return answered;
}

function startLookup(names: string[]): Promise<BestsByName> {
  const lookup = lookUpAthleteBests(names);
  if (names.length > JOINABLE_LOOKUP_MAX_NAMES) return lookup;
  for (const name of names) joinableLookups.set(name, lookup);
  const forget = () => {
    for (const name of names) joinableLookups.delete(name);
  };
  lookup.then(forget, forget);
  return lookup;
}

function lookupsFor(names: readonly string[]): Map<Promise<BestsByName>, string[]> {
  const lookups = new Map<Promise<BestsByName>, string[]>();
  const unasked: string[] = [];
  for (const name of names) {
    const running = joinableLookups.get(name);
    if (running) lookups.set(running, [...(lookups.get(running) ?? []), name]);
    else unasked.push(name);
  }
  if (unasked.length > 0) lookups.set(startLookup(unasked), unasked);
  return lookups;
}

async function downloadedHistory(names: string[]): Promise<Record<string, AthleteMeetResult[]>> {
  try {
    return await getAllCachedLiftingResultsForAthletes(names);
  } catch {
    return {};
  }
}

async function fallbackBests(
  names: readonly string[],
  stored: Record<string, StoredAthleteBests>,
): Promise<BestsByName> {
  const bests: BestsByName = {};
  const withoutStored: string[] = [];
  for (const name of names) {
    const stale = stored[name]?.bests;
    if (stale && hasAnyAthleteBest(stale)) bests[name] = stale;
    else withoutStored.push(name);
  }
  if (withoutStored.length === 0) return bests;
  const history = await downloadedHistory(withoutStored);
  for (const name of withoutStored) {
    const rows = history[name] ?? [];
    if (rows.length > 0) bests[name] = deriveDownloadedBests(rows);
  }
  return bests;
}

export async function readStoredBests(names: readonly string[]): Promise<BestsByName> {
  const uniqueNames = uniqueAthleteNames(names);
  if (uniqueNames.length === 0) return {};
  const stored = await getStoredAthleteBestsForNames(uniqueNames);
  return Object.fromEntries(uniqueNames.map((name) => [name, stored[name]?.bests ?? emptyBests()]));
}

export async function loadBests(
  names: readonly string[],
  { onDownloaded }: { onDownloaded?: (bests: BestsByName) => void } = {},
): Promise<BestsByName> {
  const bests: BestsByName = {};
  const keepRemembered = (name: string): boolean => {
    const remembered = recall(name);
    if (remembered) bests[name] = remembered;
    return remembered !== null;
  };

  const notRemembered = uniqueAthleteNames(names).filter((name) => !keepRemembered(name));
  if (notRemembered.length === 0) return bests;

  const stored = await getStoredAthleteBestsForNames(notRemembered);
  const needingLookup = notRemembered.filter((name) => {
    const entry = stored[name];
    if (entry?.isFresh) remember(name, entry.bests, entry.fetchedAt);
    return !keepRemembered(name);
  });
  if (needingLookup.length === 0) return bests;

  const lookups = Array.from(lookupsFor(needingLookup));
  let isSettled = false;
  const downloaded = onDownloaded && fallbackBests(needingLookup, stored);
  void downloaded?.then((found) => {
    if (!isSettled) onDownloaded?.(found);
  });
  const outcomes = await Promise.allSettled(lookups.map(([lookup]) => lookup));
  isSettled = true;
  const failures: unknown[] = [];
  const notAnswered: string[] = [];
  outcomes.forEach((outcome, index) => {
    if (outcome.status === "rejected") failures.push(outcome.reason);
    for (const name of lookups[index]?.[1] ?? []) {
      const answer = outcome.status === "fulfilled" ? outcome.value[name] : undefined;
      if (answer) bests[name] = answer;
      else notAnswered.push(name);
    }
  });

  if (notAnswered.length > 0) {
    const fallback = await (downloaded ?? fallbackBests(notAnswered, stored));
    for (const name of notAnswered) {
      if (fallback[name]) bests[name] = fallback[name];
    }
  }
  if (failures.length > 0 && Object.keys(bests).length === 0) throw failures[0];
  return bests;
}

export function preloadYearBests(names: readonly string[]): void {
  loadBests(names).catch(() => {});
}
