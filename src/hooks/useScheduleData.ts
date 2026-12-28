import * as Effect from "effect/Effect";
import { useCallback, useMemo, useState } from "react";
import { MeetName } from "@/data/types/meet";
import { Schedule } from "@/types/schedule";
import { calculateInitialPage } from "@/utils/dateTime";
import { packagePairRefreshed } from "@/lib/database/meet-package-pair";
import { captureClearEpoch } from "@/lib/database/offline-clears";
import { scheduleResource } from "@/lib/database/schedule-resource";
import { bugsAsFailures } from "@/lib/effects";
import { logged } from "@/lib/device-storage";
import { useMutableResource } from "@/hooks/useMutableResource";
import type { ResourceSource } from "@/lib/data/mutable-resource";

interface UseScheduleDataReturn {
  schedule: Schedule;
  isLoading: boolean;
  loadError: string | null;
  refreshError: string | null;
  initialScrollIndex: number;
  source: ResourceSource | null;
  scheduleRefreshed: Effect.Effect<void>;
  refreshSchedule: () => void;
}

export function useScheduleData(
  selectedMeet: MeetName | null,
  timeZoneIdentifier?: string,
): UseScheduleDataReturn {
  const params = useMemo<[MeetName] | null>(
    () => (selectedMeet ? [selectedMeet] : null),
    [selectedMeet],
  );
  const [emptySchedule] = useState<Schedule>([]);
  const {
    data: schedule,
    error,
    refreshError,
    isInitialLoading,
    source,
    refreshed,
  } = useMutableResource({
    resource: scheduleResource,
    params,
    initialData: emptySchedule,
  });

  const scheduleRefreshed = useMemo(() => {
    const pairRefreshed = (meet: MeetName) =>
      Effect.suspend(() => packagePairRefreshed(meet, captureClearEpoch())).pipe(
        bugsAsFailures,
        Effect.catch(logged("Could not refresh the downloaded schedule and roster", "warn")),
      );
    const pairStarted = selectedMeet
      ? Effect.forkDetach(pairRefreshed(selectedMeet), { startImmediately: true })
      : Effect.void;
    return pairStarted.pipe(Effect.andThen(refreshed), Effect.asVoid);
  }, [refreshed, selectedMeet]);
  const refreshSchedule = useCallback((): void => void Effect.runPromise(scheduleRefreshed), [scheduleRefreshed]);

  const initialScrollIndex = useMemo(() => {
    if (!schedule.length) return 0;
    return calculateInitialPage(schedule, timeZoneIdentifier);
  }, [schedule, timeZoneIdentifier]);

  return {
    schedule,
    isLoading: isInitialLoading,
    loadError: schedule.length === 0 ? (error ?? refreshError) : null,
    refreshError,
    initialScrollIndex,
    source,
    scheduleRefreshed,
    refreshSchedule,
  };
}
