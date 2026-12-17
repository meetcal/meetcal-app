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
const NO_BESTS: SortBests = {};

function covers(rows: ReadonlySet<LiftResult>, athletes: readonly LiftResult[]) {
  return athletes.every((athlete) => rows.has(athlete));
}

function startSortLookup(athletes: readonly LiftResult[]) {
  return { rows: new Set(athletes), result: getLastYearBestsBatch(uniqueAthleteNames(athletes)) };
}

export function useYearBestsForSort(
  athletes: readonly LiftResult[],
  enabled: boolean,
): SortBests {
  const [loaded, setLoaded] = useState<{ rows: ReadonlySet<LiftResult>; bests: SortBests } | null>(null);
  const pending = useRef<ReturnType<typeof startSortLookup> | null>(null);
  const bests = useMemo(
    () => loaded && covers(loaded.rows, athletes) ? loaded.bests : null,
    [athletes, loaded],
  );

  useEffect(() => {
    if (!enabled || athletes.length === 0) {
      setLoaded(null);
      return;
    }
    if (bests) return;

    let isCancelled = false;
    const running = pending.current;
    const batch = running && covers(running.rows, athletes)
      ? running
      : startSortLookup(athletes);
    pending.current = batch;
    batch.result
      .then((values) => {
        if (!isCancelled) setLoaded({ rows: batch.rows, bests: values });
      })
      .catch((error) => {
        if (isCancelled) return;
        console.warn("StartList: Failed to load athlete bests", error);
        setLoaded(null);
      })
      .finally(() => {
        if (pending.current === batch) pending.current = null;
      });

    return () => {
      isCancelled = true;
    };
  }, [athletes, enabled, bests]);

  return enabled && athletes.length > 0 && bests ? bests : NO_BESTS;
}
