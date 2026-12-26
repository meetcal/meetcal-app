import type { AthleteBests } from "@/data/types/athletes";
import { useRetryOnReconnect } from "@/hooks/useRetryOnReconnect";
import { hasAnyAthleteBest } from "@/lib/database/athlete-bests-store";
import { loadBests } from "@/lib/athlete-bests";
import { loadFailureTitle } from "@/lib/load-failure";
import type { AthleteResultsState } from "@/hooks/useAthleteResults";
import { deriveDownloadedBests, emptyBests } from "@/lib/year-bests";
import { useEffect, useState } from "react";

const IDLE_TIMEOUT_MS = 500;

export const LAST_YEAR_BESTS_FAILED_TEXT = loadFailureTitle("Bests");

export type LastYearBests = AthleteBests | "failed" | null;

export function bestsForHistory(results: AthleteResultsState): LastYearBests | "choose" {
  if (results.choice) return "choose";
  if (results.loading) return null;
  if (results.loadFailed) return "failed";
  const bests = results.details?.yearBests;
  return bests && hasAnyAthleteBest(bests) ? bests : deriveDownloadedBests(results.athleteResults);
}

export function useLastYearBests(name: string, enabled: boolean): LastYearBests {
  const [loaded, setLoaded] = useState<{ name: string; bests: AthleteBests | "failed" } | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const show = (bests: AthleteBests | "failed") => {
      if (!cancelled) setLoaded({ name, bests });
    };
    const handle = requestIdleCallback(
      () => {
        if (cancelled) return;
        loadBests([name]).then((byName) => show(byName[name] ?? emptyBests()), (error: unknown) => {
          if (__DEV__ && !cancelled) console.warn("Could not load last-year bests", error);
          show("failed");
        });
      },
      { timeout: IDLE_TIMEOUT_MS },
    );
    return () => {
      cancelled = true;
      cancelIdleCallback(handle);
    };
  }, [enabled, name, retryCount]);

  const bests = loaded?.name === name ? loaded.bests : null;
  useRetryOnReconnect(enabled && bests === "failed", () => setRetryCount((count) => count + 1));
  return bests;
}
