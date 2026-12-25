import { useCallback, useRef, useState } from "react";

export function usePullToRefresh(refresh: () => Promise<unknown>) {
  const [refreshing, setRefreshing] = useState(false);
  const isPulling = useRef(false);

  const onRefresh = useCallback(async () => {
    if (isPulling.current) return;
    isPulling.current = true;
    setRefreshing(true);
    try {
      await refresh();
    } catch (error) {
      console.error("Pull to refresh failed:", error);
    } finally {
      isPulling.current = false;
      setRefreshing(false);
    }
  }, [refresh]);

  return { refreshing, onRefresh };
}
