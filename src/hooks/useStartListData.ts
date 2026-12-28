import { useAtomValue } from "@effect/atom-react/Hooks";
import { useCallback, useEffect, useMemo, useRef } from "react";

import { isMeetName } from "@/data/types/meet";
import { useLatestRun } from "@/hooks/useLatestRun";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { useRetryOnReconnect } from "@/hooks/useRetryOnReconnect";
import { devInfo } from "@/lib/logger";
import { noStartList, startListOf } from "@/lib/start-list-load";

export function useStartListData(selectedMeet: string | null) {
  const startList = useMemo(
    () => (selectedMeet && isMeetName(selectedMeet) ? startListOf(selectedMeet) : noStartList()),
    [selectedMeet],
  );
  const { athletes, schedule, loading, loadFailure } = useAtomValue(startList.view);
  const { run, asLatest, stop } = useLatestRun();
  const loadStartedAtRef = useRef(performance.now());
  const loggedReadyRef = useRef(false);

  const load = useCallback(() => {
    loadStartedAtRef.current = performance.now();
    loggedReadyRef.current = false;
    run(startList.loaded);
  }, [run, startList]);

  useEffect(() => {
    load();
    return stop;
  }, [load, stop]);

  useRetryOnReconnect(loadFailure !== null, load);

  useEffect(() => {
    if (!__DEV__ || loggedReadyRef.current || loading || athletes.length === 0) {
      return;
    }

    loggedReadyRef.current = true;
    devInfo("[perf] start list ready", {
      elapsedMs: Math.round(performance.now() - loadStartedAtRef.current),
      meet: selectedMeet,
      athleteCount: athletes.length,
      scheduleDays: schedule.length,
    });
  }, [athletes.length, loading, schedule.length, selectedMeet]);

  const reloaded = useMemo(() => asLatest(startList.refreshed), [asLatest, startList]);
  const { refreshing, onRefresh: refresh } = usePullToRefresh(reloaded, selectedMeet);

  return { athletes, schedule, loading, refreshing, refresh, loadFailure };
}
