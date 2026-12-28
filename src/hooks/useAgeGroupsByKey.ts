import * as Effect from "effect/Effect";
import { useCallback, useEffect, useRef, useState } from "react";

import { logged } from "@/lib/device-storage";
import { bugsAsFailures } from "@/lib/effects";
import { sortAgeGroups } from "@/lib/sortAgeGroups";

type AgeGroupsOf = (key: string) => Effect.Effect<string[], unknown>;

export function useAgeGroupsByKey(ageGroupsOf: AgeGroupsOf, currentKey: string) {
  const [ageGroupsByKey, setAgeGroupsByKey] = useState<
    Readonly<Record<string, string[]>>
  >({});
  const requestedOrLoadedKeys = useRef(new Set<string>());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const requestAgeGroups = useCallback(
    (key: string) => {
      if (!key || requestedOrLoadedKeys.current.has(key)) return;
      requestedOrLoadedKeys.current.add(key);

      const shown = (ageGroups: string[]) => {
        if (!mountedRef.current) return;
        setAgeGroupsByKey((prev) => ({ ...prev, [key]: sortAgeGroups(ageGroups) }));
      };
      const mayBeAskedAgain = Effect.sync(() => requestedOrLoadedKeys.current.delete(key));

      Effect.runFork(
        ageGroupsOf(key).pipe(
          Effect.map(shown),
          bugsAsFailures,
          Effect.tapError(() => mayBeAskedAgain),
          Effect.catch(logged(`Failed to fetch age groups for ${key}`)),
        ),
      );
    },
    [ageGroupsOf],
  );

  useEffect(() => {
    requestAgeGroups(currentKey);
  }, [currentKey, requestAgeGroups]);

  return { ageGroupsByKey, requestAgeGroups };
}
