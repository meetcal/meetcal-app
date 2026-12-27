import { useAtomValue } from "@effect/atom-react/Hooks";
import * as Effect from "effect/Effect";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Alert } from "react-native";

import { useSelectedMeet } from "@/contexts/SelectedMeetContext";
import { useLatestRun } from "@/hooks/useLatestRun";
import { type BulkClaim, getOfflineActivity, subscribeOfflineActivity, withOfflineBulk, withOfflineItem } from "@/lib/database/offline-activity";
import { describeOfflineRefresh } from "@/lib/database/offline-refresh";
import { bugsAsFailures, thrownError } from "@/lib/effects";
import { offlineData, offlineDataDeleted, savedDownloadsRefreshed } from "@/lib/offline-data";
import { SUBSCRIPTION_UNCHECKED_TITLE, SubscriptionUnchecked } from "@/lib/subscription-unchecked";
import { getAnywhereOnEarthDate } from "@/utils/dateTime";
import { describeDownloadStatus, isRowStatusKnown, selectDownloadableMeets, type DownloadStatus } from "@/utils/offline";

const alert = (title: string, message: string) => Effect.sync(() => Alert.alert(title, message));

const failed = (log: string, title: string, message: string) => (failure: unknown) =>
  Effect.sync(() => {
    console.error(log, thrownError(failure));
    Alert.alert(title, message);
  });

const downloadFailed = (failure: unknown) => {
  const error = thrownError(failure);
  return error instanceof SubscriptionUnchecked
    ? failed("Download failed:", SUBSCRIPTION_UNCHECKED_TITLE, error.message)(failure)
    : failed("Download failed:", "Download Failed", "Check your connection and available storage, then try again.")(failure);
};

const busy = (reason: Exclude<BulkClaim, "claimed">) =>
  reason === "items-running"
    ? alert("Download in Progress", "Wait for the current download or removal to finish, then try again.")
    : Effect.void;

const handleDownload = (id: string, download: Effect.Effect<void, unknown>) =>
  Effect.runPromise(withOfflineItem(id, download.pipe(bugsAsFailures, Effect.catch(downloadFailed))));

const handleDelete = (title: string, id: string, remove: Effect.Effect<void, unknown>) => {
  const activity = getOfflineActivity();
  if (activity.bulk || activity.items.has(id)) return;
  const removal = remove.pipe(bugsAsFailures, Effect.catch(failed("Delete failed:", "Remove Failed", "Please try again.")));
  Alert.alert("Remove Download", `Remove ${title} from this device?`, [
    { text: "Cancel", style: "cancel" },
    { text: "Remove", style: "destructive", onPress: () => Effect.runPromise(withOfflineItem(id, removal)) },
  ]);
};

const deleteAll = offlineDataDeleted.pipe(
  bugsAsFailures,
  Effect.matchEffect({
    onSuccess: () => alert("Deleted", "All offline data has been removed from your device."),
    onFailure: failed("Delete all failed:", "Delete Failed", "Please try again."),
  }),
);

export const useOfflineData = () => {
  const { availableMeets, meetsState, isLoading: isMeetLoading } = useSelectedMeet();
  const [data] = useState(offlineData);
  const { downloadStatuses, statusesLoad } = useAtomValue(data.view);
  const { run, stop } = useLatestRun();
  const activity = useSyncExternalStore(subscribeOfflineActivity, getOfflineActivity);
  const isRefreshingAll = activity.bulk === "refresh";
  const isDeletingAll = activity.bulk === "delete";
  const currentMeets = useRef(availableMeets);

  useLayoutEffect(() => {
    currentMeets.current = availableMeets;
  }, [availableMeets]);

  useEffect(() => {
    void run(data.loaded(availableMeets));
    return stop;
  }, [activity.settled, availableMeets, data, run, stop]);

  const filteredMeets = useMemo(
    () => selectDownloadableMeets(availableMeets, getAnywhereOnEarthDate()),
    [availableMeets],
  );
  const formatLastSynced = useCallback(
    (status: DownloadStatus | undefined) => describeDownloadStatus(statusesLoad, status),
    [statusesLoad],
  );
  const isRowReady = useCallback(
    (status: DownloadStatus | undefined) => isRowStatusKnown(statusesLoad, status),
    [statusesLoad],
  );

  const confirmRefreshAll = () => {
    if (isRefreshingAll || isDeletingAll || statusesLoad !== "loaded") return;
    const refresh = Effect.suspend(() => savedDownloadsRefreshed(currentMeets.current)).pipe(
      Effect.map(describeOfflineRefresh),
      bugsAsFailures,
      Effect.matchEffect({
        onSuccess: ({ title, message }) => alert(title, message),
        onFailure: failed("Refresh all failed:", "Refresh Failed", "Please try again. Your downloaded data has been kept."),
      }),
    );
    Alert.alert("Refresh All Downloads", "This will re-download everything you already saved for offline use.", [
      { text: "Cancel", style: "cancel" },
      { text: "Refresh All", onPress: () => Effect.runPromise(withOfflineBulk("refresh", refresh, busy)) },
    ]);
  };

  const confirmDeleteAll = () => {
    if (isRefreshingAll || isDeletingAll) return;
    Alert.alert("Delete All Offline Data", "This will remove all offline data from your device.", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete All", style: "destructive", onPress: () => Effect.runPromise(withOfflineBulk("delete", deleteAll, busy)) },
    ]);
  };

  return {
    isMeetLoading,
    meetsState,
    filteredMeets,
    downloadingItems: activity.items,
    downloadStatuses,
    statusesLoad,
    isRefreshingAll,
    isDeletingAll,
    formatLastSynced,
    isRowReady,
    handleDownload,
    handleDelete,
    confirmRefreshAll,
    confirmDeleteAll,
  };
};
