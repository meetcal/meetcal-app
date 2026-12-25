import type { AthleteBests } from "@/data/types/athletes";
import { loadBests } from "@/lib/athlete-bests";
import { emptyBests } from "@/lib/year-bests";
import { useEffect, useState } from "react";

const IDLE_TIMEOUT_MS = 500;

export function useLastYearBests(name: string, enabled: boolean): AthleteBests | null {
  const [loaded, setLoaded] = useState<{ name: string; bests: AthleteBests } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const show = (bests: AthleteBests) => {
      if (!cancelled) setLoaded({ name, bests });
    };
    const handle = requestIdleCallback(
      () => {
        if (cancelled) return;
        loadBests([name]).then((byName) => show(byName[name] ?? emptyBests()), (error: unknown) => {
          if (__DEV__ && !cancelled) console.warn("Could not load last-year bests", error);
          show(emptyBests());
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
