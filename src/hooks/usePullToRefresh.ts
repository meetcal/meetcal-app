import * as Effect from "effect/Effect";
import { useCallback, useRef, useState } from "react";

import { logged } from "@/lib/device-storage";
import { bugsAsFailures } from "@/lib/effects";

type Pull = { subject: string | null };

export function usePullToRefresh(refreshed: Effect.Effect<unknown, unknown>, subject: string | null = null) {
  const [pull, setPull] = useState<Pull | null>(null);
  const latestPull = useRef<Pull | null>(null);

  const onRefresh = useCallback(() => {
    if (latestPull.current?.subject === subject) return;
    const thisPull = { subject };
    latestPull.current = thisPull;
    setPull(thisPull);
    const pullEnded = Effect.sync(() => {
      if (latestPull.current !== thisPull) return;
      latestPull.current = null;
      setPull(null);
    });
    Effect.runFork(
      refreshed.pipe(bugsAsFailures, Effect.catch(logged("Pull to refresh failed:")), Effect.ensuring(pullEnded)),
    );
  }, [refreshed, subject]);

  return { refreshing: pull !== null && pull.subject === subject, onRefresh };
}
