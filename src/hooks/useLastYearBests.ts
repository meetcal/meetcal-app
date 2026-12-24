import { getLastYearBests, type YearBests } from "@/lib/start-list-api";
import { useEffect, useState } from "react";

const IDLE_TIMEOUT_MS = 500;
const NO_BESTS: YearBests = { bestSnatch: 0, bestCJ: 0, bestTotal: 0 };

export function useLastYearBests(name: string, enabled: boolean): YearBests | null {
  const [loaded, setLoaded] = useState<{ name: string; bests: YearBests } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const show = (bests: YearBests) => {
      if (!cancelled) setLoaded({ name, bests });
    };
    const handle = requestIdleCallback(
      () => {
        if (cancelled) return;
        getLastYearBests(name).then(show, (error: unknown) => {
          if (__DEV__ && !cancelled) console.warn("Could not load last-year bests", error);
          show(NO_BESTS);
        });
      },
      { timeout: IDLE_TIMEOUT_MS },
    );
    return () => {
      cancelled = true;
      cancelIdleCallback(handle);
    };
  }, [enabled, name]);

  return loaded?.name === name ? loaded.bests : null;
}
