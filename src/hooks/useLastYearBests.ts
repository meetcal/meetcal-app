import { useRetryOnReconnect } from "@/hooks/useRetryOnReconnect";
import { loadFailureCopy } from "@/lib/load-failure";
import { getLastYearBests, type YearBests } from "@/lib/start-list-api";
import { useEffect, useState } from "react";

const IDLE_TIMEOUT_MS = 500;

export const LAST_YEAR_BESTS_FAILED_TEXT = loadFailureCopy("bests", false).title;

export type LastYearBests = YearBests | "failed" | null;

export function useLastYearBests(name: string, enabled: boolean): LastYearBests {
  const [loaded, setLoaded] = useState<{ name: string; bests: YearBests | "failed" } | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const show = (bests: YearBests | "failed") => {
      if (!cancelled) setLoaded({ name, bests });
    };
    const handle = requestIdleCallback(
      () => {
        if (cancelled) return;
        getLastYearBests(name).then(show, (error: unknown) => {
          if (__DEV__ && !cancelled) console.warn("Could not load last-year bests", error);
          show("failed");
        });
      },
      { timeout: IDLE_TIMEOUT_MS },
    );
    return () => {
      cancelled = true;
      cancelIdleCallback(handle);
    };
  }, [enabled, name, retryCount]);

  const bests = loaded?.name === name ? loaded.bests : null;
  useRetryOnReconnect(enabled && bests === "failed", () => setRetryCount((count) => count + 1));
  return bests;
}
