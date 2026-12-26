import { useMemo, useState } from "react";

import { MeetName } from "@/data/types/meet";
import { LiftResult } from "@/data/types/athletes";
import { useMutableResource } from "@/hooks/useMutableResource";
import { filterSessionAthletes, freshRosterReplacesShown } from "@/lib/athletes";
import { createMutableResource, defaultIsEqual } from "@/lib/data/mutable-resource";
import { getSessionAthletesFromMeetCache, saveSessionAthletes } from "@/lib/database/session-roster-cache";
import { captureClearEpoch, wasClearedSince } from "@/lib/database/offline-clears";
import { fetchAthletesWithSession } from "@/lib/database/queries";

export interface UseMeetAthletesReturn {
  athletes: LiftResult[];
  isLoading: boolean;
  isRefreshing: boolean;
  loadError: string | null;
  refreshError: string | null;
  refreshAthletes: () => Promise<boolean>;
}

const sessionAthletesResource = createMutableResource<
  LiftResult[],
  [MeetName, number, string]
>({
  publicRead: true,
  getKey: (meet, sessionNumber, platform) =>
    `athletes:${meet}:session:${sessionNumber}:${platform}`,
  requestScope: captureClearEpoch,
  loadCached: async (meet, sessionNumber, platform) => {
    const athletes = await getSessionAthletesFromMeetCache(
      meet,
      sessionNumber,
      platform,
    );
    return athletes.length > 0
      ? { data: athletes, lastUpdatedAt: Date.now() }
      : null;
  },
  source: {
    kind: "plain",
    fetch: async (meet, sessionNumber, platform) => {
      const requestedAt = captureClearEpoch();
      const athletes = await fetchAthletesWithSession(meet, sessionNumber, platform);
      if (wasClearedSince(meet, requestedAt)) throw new Error("Meet was cleared");
      return filterSessionAthletes(athletes, sessionNumber, platform);
    },
    persist: async (data, meet, sessionNumber, platform) => {
      if (data.length === 0) return null;
      await saveSessionAthletes(meet, sessionNumber, platform, data, captureClearEpoch());
      return { data, lastUpdatedAt: Date.now() };
    },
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
      refreshAthletes: refresh,
    }),
    [athletes, error, isInitialLoading, isRefreshing, refresh, refreshError],
  );
}
