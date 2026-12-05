import { useEffect, useState } from "react";

import type { LiftResult } from "@/data/types/athletes";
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

export function useYearBestsForSort(
  athletes: readonly LiftResult[],
  enabled: boolean,
): Record<string, YearBests> {
  const [bests, setBests] = useState<Record<string, YearBests>>({});

  useEffect(() => {
    if (!enabled) return;
    if (athletes.length === 0) {
      setBests({});
      return;
    }

    let isCancelled = false;
    const uniqueNames = Array.from(
      new Set(athletes.map((athlete) => athlete.name).filter(Boolean)),
    );
    getLastYearBestsBatch(uniqueNames)
      .then((loaded) => {
        if (!isCancelled) setBests(loaded);
      })
      .catch((error) => {
        if (isCancelled) return;
        console.warn("StartList: Failed to load athlete bests", error);
        setBests({});
      });

    return () => {
      isCancelled = true;
    };
  }, [athletes, enabled]);

  return bests;
}
