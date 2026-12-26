import { useCallback } from "react";

import { useSelectedMeet } from "@/contexts/SelectedMeetContext";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { MEETS_LOAD_FAILED_MESSAGE } from "@/lib/meets-list-state";
import { showToast } from "@/lib/toast";

export function useRefreshMeets() {
  const { refreshAvailableMeets } = useSelectedMeet();
  const refreshMeetsOrWarn = useCallback(async () => {
    try {
      await refreshAvailableMeets();
    } catch (error) {
      console.error("Error refreshing meets:", error);
      showToast({ type: "error", message: MEETS_LOAD_FAILED_MESSAGE });
    }
  }, [refreshAvailableMeets]);
  return usePullToRefresh(refreshMeetsOrWarn);
}
