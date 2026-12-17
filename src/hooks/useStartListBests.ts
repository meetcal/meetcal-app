import { useEffect, useMemo, useRef, useState } from "react";

import type { LiftResult } from "@/data/types/athletes";
import { uniqueAthleteNames } from "@/lib/athletes";
import {
  getLastYearBestsBatch,
  preloadYearBests,
  type YearBests,
} from "@/lib/start-list-api";

export const YEAR_BESTS_PREFETCH_NAME_CAP = 80;

export const YEAR_BESTS_PREFETCH_DELAY_MS = 500;

export function usePreloadYearBests(athletes: readonly LiftResult[], enabled: boolean): void {
  useEffect(() => {
    if (!enabled || athletes.length === 0) return;
    const firstNameStartsWithA = (athlete: LiftResult) =>
      ((athlete.name || "").trim().split(/\s+/)[0] || "")
        .toUpperCase()
        .startsWith("A");
    const aNames = athletes.filter(firstNameStartsWithA).map((athlete) => athlete.name);
    if (aNames.length === 0) return;
    const timer = setTimeout(
      () => preloadYearBests(aNames.slice(0, YEAR_BESTS_PREFETCH_NAME_CAP)),
      YEAR_BESTS_PREFETCH_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [athletes, enabled]);
}

type SortBests = Record<string, YearBests>;
type SortResult = { rows: ReadonlySet<LiftResult>; bests: SortBests };
type LoadedSort = SortResult & { selection: readonly LiftResult[] };
type SortLookup = { rows: ReadonlySet<LiftResult>; result: Promise<SortBests> };
const NO_BESTS: SortBests = {};

function hasAllBests(result: SortResult, athletes: readonly LiftResult[]) {
  return athletes.every(
    (athlete) => result.rows.has(athlete) && Object.hasOwn(result.bests, athlete.name),
  );
}

function bestsForSelection(loaded: LoadedSort | null, athletes: readonly LiftResult[]) {
  if (!loaded) return null;
  return loaded.selection === athletes || hasAllBests(loaded, athletes) ? loaded.bests : null;
}

function startSortLookup(athletes: readonly LiftResult[], previous: SortResult[]): SortLookup {
  const rows = new Set(athletes);
  const names = uniqueAthleteNames(athletes);
  const shared: SortBests = {};
  for (const source of previous) {
    for (const athlete of source.rows) {
      const bests = source.bests[athlete.name];
      if (rows.has(athlete) && bests) shared[athlete.name] = bests;
    }
  }
  const missing = previous.length === 0 ? names : names.filter((name) => !Object.hasOwn(shared, name));
  if (missing.length === names.length) return { rows, result: getLastYearBestsBatch(names) };
  if (missing.length === 0) return { rows, result: Promise.resolve(shared) };
  const result = getLastYearBestsBatch(missing).then(
    (values) => ({ ...shared, ...values }),
    () => shared,
  );
  return { rows, result };
}

export function useYearBestsForSort(
  athletes: readonly LiftResult[],
  enabled: boolean,
): SortBests {
  const [loaded, setLoaded] = useState<LoadedSort | null>(null);
  const pending = useRef(new Set<SortLookup>());
  const bests = useMemo(() => bestsForSelection(loaded, athletes), [athletes, loaded]);

  useEffect(() => {
    if (!enabled || athletes.length === 0) {
      setLoaded(null);
      return;
    }
    if (bests) return;

    let isCancelled = false;
    const running = pending.current;
    async function load() {
      const previous: SortResult[] = loaded ? [loaded] : [];
      for (const batch of Array.from(running)) {
        if (!athletes.some((athlete) => batch.rows.has(athlete))) continue;
        try {
          const values = await batch.result;
          if (isCancelled) return;
          const result = { rows: batch.rows, bests: values };
          if (hasAllBests(result, athletes)) {
            setLoaded({ ...result, selection: athletes });
            return;
          }
          previous.push(result);
        } catch (error) {
          if (isCancelled) return;
          if (athletes.every((athlete) => batch.rows.has(athlete))) throw error;
        }
      }
      const batch = startSortLookup(athletes, previous);
      running.add(batch);
      try {
        const values = await batch.result;
        if (!isCancelled) setLoaded({ rows: batch.rows, bests: values, selection: athletes });
      } finally {
        running.delete(batch);
      }
    }

    load().catch((error) => {
      if (!isCancelled) console.warn("StartList: Failed to load athlete bests", error);
    });

    return () => {
      isCancelled = true;
    };
  }, [athletes, enabled, bests, loaded]);

  return enabled && athletes.length > 0 && bests ? bests : NO_BESTS;
}
