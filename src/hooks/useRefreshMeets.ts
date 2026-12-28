import * as Effect from "effect/Effect";
import { useMemo } from "react";

import { useSelectedMeet } from "@/contexts/SelectedMeetContext";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { bugsAsFailures } from "@/lib/effects";
import { failureToasted } from "@/lib/failure-toast";
import { MEETS_LOAD_FAILED_MESSAGE } from "@/lib/meets-list-state";

export function useRefreshMeets() {
  const { availableMeetsRefreshed } = useSelectedMeet();
  const refreshedOrWarned = useMemo(
    () => availableMeetsRefreshed.pipe(bugsAsFailures, Effect.catch(failureToasted("Error refreshing meets:", MEETS_LOAD_FAILED_MESSAGE))),
    [availableMeetsRefreshed],
  );
  return usePullToRefresh(refreshedOrWarned);
}
