import { useAtomValue } from "@effect/atom-react/Hooks";
import { useEffect, useMemo, useState } from "react";

import type { LiftResult } from "@/data/types/athletes";
import { useLatestRun } from "@/hooks/useLatestRun";
import type { BestsByAthlete } from "@/lib/athlete-bests";
import { bestsForSelection, firstBestsPreloaded, startListBests } from "@/lib/start-list-bests";

const NO_BESTS: BestsByAthlete = {};

export function usePreloadYearBests(athletes: readonly LiftResult[], enabled: boolean): void {
  const { run, stop } = useLatestRun();
  useEffect(() => {
    if (!enabled) return;
    void run(firstBestsPreloaded(athletes));
    return stop;
  }, [athletes, enabled, run, stop]);
}

export function useYearBestsForSort(athletes: readonly LiftResult[], enabled: boolean): BestsByAthlete {
  const [sort] = useState(startListBests);
  const { loaded } = useAtomValue(sort.view);
  const { run, stop } = useLatestRun();
  const isWanted = enabled && athletes.length > 0;
  const bests = useMemo(() => (isWanted ? bestsForSelection(loaded, athletes) : null), [athletes, isWanted, loaded]);
  const isMissing = isWanted && bests === null;

  useEffect(() => {
    if (!isWanted) void run(sort.cleared);
    if (!isMissing) return;
    void run(sort.loaded(athletes));
    return stop;
  }, [athletes, isMissing, isWanted, run, sort, stop]);

  return bests ?? NO_BESTS;
}
