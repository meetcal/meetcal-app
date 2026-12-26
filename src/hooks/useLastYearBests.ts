import { useAtomValue } from "@effect/atom-react/Hooks";
import { useEffect, useState } from "react";

import { useLatestRun } from "@/hooks/useLatestRun";
import { useRetryOnReconnect } from "@/hooks/useRetryOnReconnect";
import type { AthleteResultsState } from "@/hooks/useAthleteResults";
import { hasAnyAthleteBest } from "@/lib/database/athlete-bests-store";
import { lastYearBests, type LastYearBests } from "@/lib/last-year-bests";
import { loadFailureTitle } from "@/lib/load-failure";
import { deriveDownloadedBests } from "@/lib/year-bests";

export const LAST_YEAR_BESTS_FAILED_TEXT = loadFailureTitle("Bests");

export function bestsForHistory(results: AthleteResultsState): LastYearBests | "choose" {
  if (results.choice) return "choose";
  if (results.loading) return null;
  if (results.loadError !== null) return "failed";
  const bests = results.details?.yearBests;
  return bests && hasAnyAthleteBest(bests) ? bests : deriveDownloadedBests(results.athleteResults);
}

export function useLastYearBests(name: string, enabled: boolean): LastYearBests {
  const [lastYear] = useState(lastYearBests);
  const loaded = useAtomValue(lastYear.view);
  const { run, stop } = useLatestRun();

  useEffect(() => {
    if (!enabled) return;
    void run(lastYear.loaded(name));
    return stop;
  }, [enabled, lastYear, name, run, stop]);

  const bests = loaded.name === name ? loaded.bests : null;
  useRetryOnReconnect(enabled && bests === "failed", () => void run(lastYear.loaded(name)));
  return bests;
}
