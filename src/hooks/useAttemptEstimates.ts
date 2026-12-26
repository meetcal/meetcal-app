import { useAtomValue } from "@effect/atom-react/Hooks";
import { useCallback, useEffect, useMemo } from "react";

import { useLatestRun } from "@/hooks/useLatestRun";
import {
  attemptEstimatesOf,
  noAttemptEstimates,
  type AttemptEstimatesView,
  type EstimatedSession,
} from "@/lib/attempt-estimates-load";

type AttemptEstimatesState = AttemptEstimatesView & { reload: () => Promise<void> };

export function useAttemptEstimates({
  meet,
  sessionNumber,
  platform,
  hasValidParams,
}: EstimatedSession & { hasValidParams: boolean }): AttemptEstimatesState {
  const estimates = useMemo(
    () => (hasValidParams ? attemptEstimatesOf({ meet, sessionNumber, platform }) : noAttemptEstimates()),
    [hasValidParams, meet, sessionNumber, platform],
  );
  const shown = useAtomValue(estimates.view);
  const { run, stop } = useLatestRun();

  const reload = useCallback(() => run(estimates.loaded), [run, estimates]);

  useEffect(() => {
    void reload();
    return stop;
  }, [reload, stop]);

  return { ...shown, reload };
}
