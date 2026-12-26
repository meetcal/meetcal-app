import { useAtomValue } from "@effect/atom-react/Hooks";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useLatestRun } from "@/hooks/useLatestRun";
import { useRetryOnReconnect } from "@/hooks/useRetryOnReconnect";
import type { AthleteRequest } from "@/lib/api/results-api";
import {
  athleteResultsOf,
  canRetryFullHistory,
  noAthleteResults,
  type AnsweredPages,
  type AthleteResultsView,
} from "@/lib/athlete-results-load";
import { athleteRequestKey } from "@/lib/athlete-results-route";

export type AthleteResultsState = AthleteResultsView & { retryLoad: () => void };

export function useAthleteResults(
  request: AthleteRequest | null,
  { keepsForOffline = true }: { keepsForOffline?: boolean } = {},
): AthleteResultsState {
  const [answered] = useState<AnsweredPages>(() => new Map());
  const key = request && athleteRequestKey(request);
  const results = useMemo(
    () => (request ? athleteResultsOf(request, answered) : noAthleteResults()),
    // oxlint-disable-next-line react/exhaustive-deps -- the key stands for the request, which a caller may pass as a new object with the same content
    [key, answered],
  );
  const shown = useAtomValue(results.view);
  const { run, stop } = useLatestRun();

  const load = useCallback(() => void run(results.loaded({ keepsForOffline })), [run, results, keepsForOffline]);

  useEffect(() => {
    load();
    return stop;
  }, [load, stop]);

  useRetryOnReconnect(canRetryFullHistory(shown.loadOutcome), load);

  return { ...shown, retryLoad: load };
}
