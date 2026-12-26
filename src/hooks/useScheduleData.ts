import { useCallback, useMemo, useState } from "react";
import { MeetName } from "@/data/types/meet";
import { Schedule } from "@/types/schedule";
import { calculateInitialPage } from "@/utils/dateTime";
import { refreshPackagePair } from "@/lib/database/meet-package-pair";
import { captureClearEpoch } from "@/lib/database/offline-clears";
import { scheduleResource } from "@/lib/database/schedule-resource";
import { useMutableResource } from "@/hooks/useMutableResource";
import type { ResourceSource } from "@/lib/data/mutable-resource";

interface UseScheduleDataReturn {
  schedule: Schedule;
  isLoading: boolean;
  loadError: string | null;
  refreshError: string | null;
  initialScrollIndex: number;
  source: ResourceSource | null;
  refreshSchedule: () => Promise<void>;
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
    refresh,
  } = useMutableResource({
    resource: scheduleResource,
    params,
    initialData: emptySchedule,
  });

  const refreshSchedule = useCallback(async () => {
    if (selectedMeet) {
      refreshPackagePair(selectedMeet, captureClearEpoch()).catch((failure: unknown) => {
        console.warn("Could not refresh the downloaded schedule and roster", failure);
      });
    }
    await refresh();
  }, [refresh, selectedMeet]);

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
    refreshSchedule,
  };
}
