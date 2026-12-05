import { useCallback, useEffect, useRef, useState } from "react";

import { showToast } from "@/components/ui/Toast";
import type { LiftResult } from "@/data/types/athletes";
import { isMeetName, type MeetName } from "@/data/types/meet";
import { getMeetData } from "@/lib/database/meet-data-reads";
import { markMeetAthletesCurrent, saveMeetAthletes, saveMeetSchedule } from "@/lib/database/meet-data-saves";
import { getMeetAthletesTag } from "@/lib/database/offline-store-index";
import { fetchRosterTagged, fetchSchedule } from "@/lib/database/queries";
import { useRetryOnReconnect } from "@/hooks/useRetryOnReconnect";
import {
  FRESH_SNAPSHOT_TTL_MS,
  freshRosterReplacesShown,
  isSnapshotFresh,
} from "@/lib/athletes";
import { emptyLoadFailure, type LoadFailure } from "@/lib/load-failure";
import { devInfo } from "@/lib/logger";
import { isNetworkAvailable } from "@/lib/networkUtils";
import type { Schedule } from "@/types/schedule";

export { FRESH_SNAPSHOT_TTL_MS, isSnapshotFresh };

const REFRESH_FAILED_MESSAGE = "Failed to refresh start list data. Please try again.";

async function loadMeetSnapshot(meet: MeetName) {
  const cachedMeetData = await getMeetData(meet).catch(() => null);
  return {
    cachedAthletes: cachedMeetData?.athletes ?? [],
    cachedSchedule: cachedMeetData?.schedule ?? [],
    athletesSyncedAt: cachedMeetData?.athletesSyncedAt ?? 0,
  };
}

export function useStartListData(selectedMeet: string | null) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [athletes, setAthletes] = useState<LiftResult[]>([]);
  const [schedule, setSchedule] = useState<Schedule>([]);
  const [loadFailure, setLoadFailure] = useState<LoadFailure | null>(null);
  const latestLoadIdRef = useRef(0);
  const loadStartedAtRef = useRef(performance.now());
  const loggedReadyRef = useRef(false);

  const load = useCallback(
    async (forceRefresh = false) => {
      if (!selectedMeet || !isMeetName(selectedMeet)) {
        setAthletes([]);
        setSchedule([]);
        setLoadFailure(null);
        setLoading(false);
        return;
      }

      const validMeet = selectedMeet;
      const requestId = ++latestLoadIdRef.current;
      const isStale = () => requestId !== latestLoadIdRef.current;
      if (!forceRefresh) {
        loadStartedAtRef.current = performance.now();
        loggedReadyRef.current = false;
        setLoadFailure(null);
        setLoading(true);
      }

      const snapshot = await loadMeetSnapshot(validMeet);
      if (isStale()) return;

      if (!forceRefresh) {
        setAthletes(snapshot.cachedAthletes);
        setSchedule(snapshot.cachedSchedule);
        if (snapshot.cachedAthletes.length > 0) setLoadFailure(null);
        setLoading(false);
        if (
          snapshot.cachedAthletes.length > 0 &&
          snapshot.cachedSchedule.length > 0 &&
          isSnapshotFresh(snapshot.athletesSyncedAt, Date.now())
        ) {
          return;
        }
      }

      const hasNetwork = await isNetworkAvailable();
      if (isStale()) return;
      if (!hasNetwork) {
        setLoadFailure(
          emptyLoadFailure({
            shownCount: snapshot.cachedAthletes.length,
            hasNetwork,
            requestFailed: false,
          }),
        );
        setLoading(false);
        if (forceRefresh) {
          showToast({ type: "error", message: REFRESH_FAILED_MESSAGE });
          setAthletes(snapshot.cachedAthletes);
          setSchedule(snapshot.cachedSchedule);
        }
        return;
      }

      const rosterTag = snapshot.cachedAthletes.length > 0 ? await getMeetAthletesTag(validMeet) : null;
      if (isStale()) return;
      const [rosterResult, scheduleResult] = await Promise.allSettled([
        fetchRosterTagged(validMeet, rosterTag),
        fetchSchedule(validMeet),
      ]);

      if (isStale()) return;

      let nextAthletes = snapshot.cachedAthletes;
      let nextSchedule = snapshot.cachedSchedule;

      const rosterAnswer = rosterResult.status === "fulfilled" ? rosterResult.value : null;
      if (rosterAnswer?.status === "unchanged") {
        markMeetAthletesCurrent(validMeet).catch((error: unknown) => {
          console.warn("Could not mark the stored roster current", error);
        });
      } else if (
        rosterAnswer?.status === "fresh" &&
        freshRosterReplacesShown(rosterAnswer.value.length, snapshot.cachedAthletes.length)
      ) {
        nextAthletes = rosterAnswer.value;
        saveMeetAthletes(validMeet, nextAthletes, rosterAnswer.tag).catch((error: unknown) => {
          console.warn("Could not store the roster", error);
        });
      }

      if (scheduleResult.status === "fulfilled") {
        nextSchedule = scheduleResult.value;
        if (nextSchedule.length > 0) {
          saveMeetSchedule(validMeet, nextSchedule).catch(() => {});
        }
      }

      if (rosterResult.status === "rejected" && forceRefresh) {
        showToast({ type: "error", message: REFRESH_FAILED_MESSAGE });
      }

      setAthletes(nextAthletes);
      setSchedule(nextSchedule);
      setLoadFailure(
        emptyLoadFailure({
          shownCount: nextAthletes.length,
          hasNetwork,
          requestFailed: rosterResult.status === "rejected",
        }),
      );
      setLoading(false);
    },
    [selectedMeet],
  );

  useEffect(() => {
    void load(false);
    return () => {
      latestLoadIdRef.current += 1;
    };
  }, [load]);

  useRetryOnReconnect(loadFailure !== null, () => {
    void load(false);
  });

  useEffect(() => {
    if (!__DEV__ || loggedReadyRef.current || loading || athletes.length === 0) {
      return;
    }

    loggedReadyRef.current = true;
    devInfo("[perf] start list ready", {
      elapsedMs: Math.round(performance.now() - loadStartedAtRef.current),
      meet: selectedMeet,
      athleteCount: athletes.length,
      scheduleDays: schedule.length,
    });
  }, [athletes.length, loading, schedule.length, selectedMeet]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await load(true);
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  return { athletes, schedule, loading, refreshing, refresh, loadFailure };
}
