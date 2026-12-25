import { useCallback, useRef, useState } from "react";

type Pull = { subject: string | null };

export function usePullToRefresh(refresh: () => Promise<unknown>, subject: string | null = null) {
  const [pull, setPull] = useState<Pull | null>(null);
  const latestPull = useRef<Pull | null>(null);

  const onRefresh = useCallback(async () => {
    if (latestPull.current?.subject === subject) return;
    const thisPull = { subject };
    latestPull.current = thisPull;
    setPull(thisPull);
    try {
      await refresh();
    } catch (error) {
      console.error("Pull to refresh failed:", error);
    } finally {
      if (latestPull.current === thisPull) {
        latestPull.current = null;
        setPull(null);
      }
    }
  }, [refresh, subject]);

  return { refreshing: pull !== null && pull.subject === subject, onRefresh };
}
