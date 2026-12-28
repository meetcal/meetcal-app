import * as Effect from "effect/Effect";
import { useMemo, useState } from "react";

import { MeetName } from "@/data/types/meet";
import { LiftResult } from "@/data/types/athletes";
import { useMutableResource } from "@/hooks/useMutableResource";
import { filterSessionAthletes, freshRosterReplacesShown } from "@/lib/athletes";
import { createMutableResource, defaultIsEqual } from "@/lib/data/mutable-resource";
import { captureClearEpoch } from "@/lib/database/offline-clears";
import { unlessClearedSince } from "@/lib/database/prefetch-requests";
import { sessionRosterSaved, storedSessionRoster } from "@/lib/database/session-roster-cache";
import { latestSessionRoster } from "@/lib/database/queries";

export interface UseMeetAthletesReturn {
  athletes: LiftResult[];
  isLoading: boolean;
  isRefreshing: boolean;
  loadError: string | null;
  refreshError: string | null;
  athletesRefreshed: Effect.Effect<boolean>;
  refreshAthletes: () => void;
}

const sessionAthletesResource = createMutableResource<
  LiftResult[],
  [MeetName, number, string]
>({
  publicRead: true,
  getKey: (meet, sessionNumber, platform) =>
    `athletes:${meet}:session:${sessionNumber}:${platform}`,
  requestScope: captureClearEpoch,
  loadCached: (meet, sessionNumber, platform) =>
    storedSessionRoster(meet, sessionNumber, platform).pipe(
      Effect.map((athletes) => (athletes.length > 0 ? { data: athletes, lastUpdatedAt: Date.now() } : null)),
    ),
  source: {
    kind: "plain",
    fetch: (meet, sessionNumber, platform) => {
      const requestedAt = captureClearEpoch();
      return latestSessionRoster(meet, sessionNumber, platform).pipe(
        Effect.tap(() => unlessClearedSince(meet, requestedAt)),
        Effect.map((athletes) => filterSessionAthletes(athletes, sessionNumber, platform)),
      );
    },
    persist: (data, meet, sessionNumber, platform) =>
      data.length === 0
        ? Effect.succeed(null)
        : sessionRosterSaved(meet, sessionNumber, platform, data, captureClearEpoch()).pipe(Effect.map(() => ({ data, lastUpdatedAt: Date.now() }))),
  },
  keepCached: (cached, fresh) =>
    !freshRosterReplacesShown(fresh.length, cached.length),
  isEqual: defaultIsEqual,
});

export function useSessionAthletes(
  selectedMeet: MeetName | null,
  sessionNumber: number,
  platform: string,
): UseMeetAthletesReturn {
  const params = useMemo<[MeetName, number, string] | null>(
    () => (selectedMeet ? [selectedMeet, sessionNumber, platform] : null),
    [platform, selectedMeet, sessionNumber],
  );
  const [emptyAthletes] = useState<LiftResult[]>([]);
  const {
    data: athletes,
    error,
    refreshError,
    isInitialLoading,
    isRefreshing,
    refreshed,
    refresh,
  } = useMutableResource({
    resource: sessionAthletesResource,
    params,
    initialData: emptyAthletes,
  });

  return useMemo(
    () => ({
      athletes,
      isLoading: isInitialLoading,
      isRefreshing,
      loadError: athletes.length === 0 ? (error ?? refreshError) : null,
      refreshError,
      athletesRefreshed: refreshed,
      refreshAthletes: refresh,
    }),
    [athletes, error, isInitialLoading, isRefreshing, refresh, refreshed, refreshError],
  );
}
