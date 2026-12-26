import {
  useSelectedMeet,
} from "@/contexts/SelectedMeetContext";
import {
  clearOfflineDatasets,
  OFFLINE_DATASETS,
  offlineDatasetStatuses,
  readSyncTime,
} from "@/lib/database/offline-datasets";
import {
  describeOfflineRefresh,
  refreshOfflineDownloads,
} from "@/lib/database/offline-refresh";
import { clearBrowseCaches } from "@/lib/database/offline-cache";
import { clearAllAthleteHistory } from "@/lib/database/athlete-history-clears";
import { clearAllMeetData } from "@/lib/database/meet-data-clears";
import { getExplicitlyDownloadedMeetIds } from "@/lib/database/meet-downloads-registry";
import { getDownloadSyncTime } from "@/lib/database/meet-package-health";
import { captureClearEpoch } from "@/lib/database/offline-clears";
import { totalTally } from "@/lib/device-storage";
import { SUBSCRIPTION_UNCHECKED_TITLE, SubscriptionUnchecked } from "@/lib/subscription-unchecked";
import {
  getAnywhereOnEarthDate,
} from "@/utils/dateTime";
import {
  claimOfflineBulk,
  claimOfflineItem,
  getOfflineActivity,
  releaseOfflineBulk,
  releaseOfflineItem,
  subscribeOfflineActivity,
  type OfflineBulkAction,
} from "@/lib/database/offline-activity";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Alert,
} from "react-native";
import {
  describeDownloadStatus,
  isRowStatusKnown,
  getMeetDownloadId,
  selectDownloadableMeets,
  type DownloadStatus,
  type DownloadStatusesLoad,
} from "@/utils/offline";

export const useOfflineData = () => {
  const { availableMeets, meetsState, isLoading: isMeetLoading } = useSelectedMeet();
  const [downloadStatuses, setDownloadStatuses] = useState<
    Record<string, DownloadStatus>
  >({});
  const [statusesLoad, setStatusesLoad] =
    useState<DownloadStatusesLoad>("loading");
  const activity = useSyncExternalStore(
    subscribeOfflineActivity,
    getOfflineActivity,
  );
  const downloadingItems = activity.items;
  const isRefreshingAll = activity.bulk === "refresh";
  const isDeletingAll = activity.bulk === "delete";

  const filteredMeets = useMemo(
    () =>
      selectDownloadableMeets(
        availableMeets,
        getAnywhereOnEarthDate(),
      ),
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

      const loadStatuses = useCallback(async () => {
        const nextStatuses: Record<string, DownloadStatus> = await offlineDatasetStatuses();

        const downloadedMeetIds = await getExplicitlyDownloadedMeetIds();
        for (const meet of availableMeets) {
          const isDownloaded = downloadedMeetIds.has(meet.name);
          const syncedAt = isDownloaded ? await readSyncTime(meet.name, () => getDownloadSyncTime(meet.name)) : null;
          nextStatuses[getMeetDownloadId(meet.name)] =
            syncedAt === "unreadable"
              ? { isDownloaded, lastSynced: null, isUnreadable: true }
              : { isDownloaded, lastSynced: syncedAt };
        }

        return nextStatuses;
      }, [availableMeets]);
    
      useEffect(() => {
        let cancelled = false;
        loadStatuses()
          .then((nextStatuses) => {
            if (cancelled) return;
            setDownloadStatuses(nextStatuses);
            setStatusesLoad("loaded");
          })
          .catch((error) => {
            console.error("Failed to load offline download statuses:", error);
            if (cancelled) return;
            setStatusesLoad("failed");
          });
        return () => {
          cancelled = true;
        };
      }, [loadStatuses, activity.settled]);
    
      const handleDownload = async (id: string, action: () => Promise<void>) => {
        if (!claimOfflineItem(id)) return;
        try {
          await action();
        } catch (error) {
          console.error("Download failed:", error);
          if (error instanceof SubscriptionUnchecked) Alert.alert(SUBSCRIPTION_UNCHECKED_TITLE, error.message);
          else Alert.alert(
            "Download Failed",
            "Check your connection and available storage, then try again.",
          );
        } finally {
          releaseOfflineItem(id);
        }
      };
    
      const handleDelete = async (
        title: string,
        id: string,
        action: () => Promise<void>,
      ) => {
        const busy = getOfflineActivity();
        if (busy.bulk || busy.items.has(id)) return;
        Alert.alert("Remove Download", `Remove ${title} from this device?`, [
          { text: "Cancel", style: "cancel" },
          {
            text: "Remove",
            style: "destructive",
            onPress: async () => {
              if (!claimOfflineItem(id)) return;
              try {
                await action();
              } catch (error) {
                console.error("Delete failed:", error);
                Alert.alert("Remove Failed", "Please try again.");
              } finally {
                releaseOfflineItem(id);
              }
            },
          },
        ]);
      };
    
      const claimBulkAction = (action: OfflineBulkAction): boolean => {
        const claim = claimOfflineBulk(action);
        if (claim === "items-running") {
          Alert.alert(
            "Download in Progress",
            "Wait for the current download or removal to finish, then try again.",
          );
        }
        return claim === "claimed";
      };

      const refreshAllDownloadedData = async () => {
        if (!claimBulkAction("refresh")) return;

        try {
          const requestedAt = captureClearEpoch();
          const statuses = await loadStatuses();
          const result = await refreshOfflineDownloads(
            OFFLINE_DATASETS.filter(({ id }) => statuses[id]?.isDownloaded || statuses[id]?.isUnreadable),
            availableMeets
              .filter(
                (meet) =>
                  statuses[getMeetDownloadId(meet.name)]?.isDownloaded,
              )
              .map((meet) => ({ name: meet.name, endDate: meet.dates?.end })),
            requestedAt,
          );
          const { title, message } = describeOfflineRefresh(result);
          Alert.alert(title, message);
        } catch (error) {
          console.error("Refresh all failed:", error);
          Alert.alert(
            "Refresh Failed",
            "Please try again. Your downloaded data has been kept.",
          );
        } finally {
          releaseOfflineBulk("refresh");
        }
      };
    
      const deleteAllOfflineData = async () => {
        if (!claimBulkAction("delete")) return;
        try {
          const { failed } = totalTally([
            await clearOfflineDatasets(),
            await clearBrowseCaches(),
            await clearAllMeetData(),
            await clearAllAthleteHistory(),
          ]);
          if (failed > 0) {
            throw new Error(`Could not clear ${failed} part(s) of the offline data`);
          }

          Alert.alert(
            "Deleted",
            "All offline data has been removed from your device.",
          );
        } catch (error) {
          console.error("Delete all failed:", error);
          Alert.alert("Delete Failed", "Please try again.");
        } finally {
          releaseOfflineBulk("delete");
        }
      };
    
      const confirmRefreshAll = () => {
        if (isRefreshingAll || isDeletingAll || statusesLoad !== "loaded") return;
        Alert.alert(
          "Refresh All Downloads",
          "This will re-download everything you already saved for offline use.",
          [
            { text: "Cancel", style: "cancel" },
            { text: "Refresh All", onPress: refreshAllDownloadedData },
          ],
        );
      };
    
  const confirmDeleteAll = () => {
    if (isRefreshingAll || isDeletingAll) return;
    Alert.alert(
      "Delete All Offline Data",
      "This will remove all offline data from your device.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete All",
          style: "destructive",
          onPress: () => deleteAllOfflineData(),
        },
      ]
    );
  };

  return {
    isMeetLoading,
    meetsState,
    filteredMeets,
    downloadingItems,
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
