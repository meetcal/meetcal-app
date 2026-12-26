import { useAtomValue } from "@effect/atom-react/Hooks";
import { useEffect, useState } from "react";

import { useLatestRun } from "@/hooks/useLatestRun";
import { useRetryOnReconnect } from "@/hooks/useRetryOnReconnect";
import { lastYearBests, type LastYearBests } from "@/lib/last-year-bests";
import { loadFailureTitle } from "@/lib/load-failure";

export const LAST_YEAR_BESTS_FAILED_TEXT = loadFailureTitle("Bests");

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
