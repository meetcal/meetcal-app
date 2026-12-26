import { SLIDE_IN_FROM_RIGHT, stackHeaderOptions } from "@/lib/stack-header-options";
import DownloadRow from "@/components/offline/DownloadRow";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { ThemedText } from "@/components/ui/ThemedText";
import { ThemedView } from "@/components/ui/ThemedView";
import { useAppColors } from "@/hooks/useAppColors";
import { downloadMeetForOffline, OFFLINE_DATASETS } from "@/lib/database/offline-datasets";
import { clearOfflineCache } from "@/lib/database/offline-cache";
import { clearMeetData } from "@/lib/database/meet-data-clears";
import { useOfflineData } from "@/hooks/useOfflineData";
import { getMeetDownloadId, isDownloadIncomplete } from "@/utils/offline";
import { Stack } from "expo-router";
import React from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { FallbackHeader } from "@/components/ui/FallbackHeader";
import { SubscriptionGate } from "@/components/ui/SubscriptionGate";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";
import { useRefreshMeets } from "@/hooks/useRefreshMeets";
import { noMeetsMessage } from "@/lib/meets-list-state";

const OFFLINE_DATA_ROUTE = "/schedule-toolbar/offline-data";

export default function OfflineDataScreen() {
  return (
    <SubscriptionGate from={OFFLINE_DATA_ROUTE} feature="offline-data">
      <OfflineDataContent />
    </SubscriptionGate>
  );
}

function OfflineDataContent() {
  const screenInsets = useScreenHorizontalInsets();
  const colors = useAppColors();
  const { refreshing: isRefreshingMeets, onRefresh: refreshMeets } = useRefreshMeets();
  const {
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
  } = useOfflineData();
  const rowsDisabled = isRefreshingAll || isDeletingAll || statusesLoad !== "loaded";

  if (isMeetLoading) {
    return (
      <ThemedView
        style={[
          styles.container,
          {
            backgroundColor: colors.background,
            justifyContent: "center",
            alignItems: "center",
          },
        ]}
      >
        <FallbackHeader title="Offline Data" />
        <ActivityIndicator size="large" color={colors.link} />
      </ThemedView>
    );
  }

  return (
    <ThemedView
      style={[styles.container, { backgroundColor: colors.background }, screenInsets]}
    >
      <Stack.Screen
        options={{
          ...stackHeaderOptions(colors),
          ...SLIDE_IN_FROM_RIGHT,
          title: "Offline Data",
          ...(Platform.OS === "ios"
            ? {
                unstable_headerRightItems: () => [
                  {
                    type: "button" as const,
                    label: "Refresh All Offline Data",
                    icon: {
                      type: "sfSymbol" as const,
                      name: "arrow.clockwise" as const,
                    },
                    tintColor: colors.link,
                    disabled: rowsDisabled,
                    onPress: confirmRefreshAll,
                  },
                  {
                    type: "button" as const,
                    label: "Delete All Offline Data",
                    icon: { type: "sfSymbol" as const, name: "trash" as const },
                    tintColor: colors.danger,
                    disabled: isRefreshingAll || isDeletingAll,
                    onPress: confirmDeleteAll,
                  },
                ],
              }
            : {
                headerRight: () => (
                  <View style={styles.headerActions}>
                    <Pressable
                      onPress={confirmRefreshAll}
                      disabled={rowsDisabled}
                      accessibilityRole="button"
                      accessibilityLabel="Refresh All Offline Data"
                      style={({ pressed }) => [
                        styles.headerButton,
                        pressed && { opacity: 0.7 },
                      ]}
                    >
                      {isRefreshingAll ? (
                        <ActivityIndicator size="small" color={colors.link} />
                      ) : (
                        <IconSymbol
                          name="arrow.clockwise"
                          size={20}
                          color={colors.link}
                        />
                      )}
                    </Pressable>
                    <Pressable
                      onPress={confirmDeleteAll}
                      disabled={isRefreshingAll || isDeletingAll}
                      accessibilityRole="button"
                      accessibilityLabel="Delete All Offline Data"
                      style={({ pressed }) => [
                        styles.headerButton,
                        pressed && { opacity: 0.7 },
                      ]}
                    >
                      {isDeletingAll ? (
                        <ActivityIndicator size="small" color={colors.danger} />
                      ) : (
                        <IconSymbol
                          name="trash"
                          size={20}
                          color={colors.danger}
                        />
                      )}
                    </Pressable>
                  </View>
                ),
              }),
        }}
      />

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        contentInsetAdjustmentBehavior="automatic"
      >
        <View style={styles.section}>
          <ThemedText style={[styles.sectionTitle, { color: colors.text }]}>
            Schedule & Start List
          </ThemedText>
          <View
            style={[
              styles.card,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            {filteredMeets.length === 0 && (
              <View style={styles.emptyRow}>
                <ThemedText
                  style={[styles.emptyText, { color: colors.secondaryText }]}
                >
                  {noMeetsMessage(isRefreshingMeets ? "loading" : meetsState, "No meets available right now.")}
                </ThemedText>
                {meetsState === "failed" && !isRefreshingMeets && (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void refreshMeets()}
                    hitSlop={8}
                    style={({ pressed }) => [styles.retry, pressed && { opacity: 0.7 }]}
                  >
                    <ThemedText style={[styles.emptyText, { color: colors.link }]}>Retry</ThemedText>
                  </Pressable>
                )}
              </View>
            )}
            {filteredMeets.map((meet) => {
              const id = getMeetDownloadId(meet.name);
              const status = downloadStatuses[id];
              const isDownloading = downloadingItems.has(id);
              const download = () =>
                handleDownload(id, () => downloadMeetForOffline({ name: meet.name, endDate: meet.dates?.end }));
              return (
                <DownloadRow
                  key={id}
                  title={meet.name}
                  subtitle={formatLastSynced(status)}
                  isDownloaded={status?.isDownloaded ?? false}
                  isDownloading={isDownloading}
                  disabled={rowsDisabled || !isRowReady(status)}
                  colors={colors}
                  onDownload={download}
                  onRetry={statusesLoad === "loaded" && isDownloadIncomplete(status) ? download : undefined}
                  onDelete={() =>
                    handleDelete(meet.name, id, () => clearMeetData(meet.name))
                  }
                />
              );
            })}
          </View>
        </View>

        <View style={styles.section}>
          <ThemedText style={[styles.sectionTitle, { color: colors.text }]}>
            Competition Data
          </ThemedText>
          <View
            style={[
              styles.card,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            {OFFLINE_DATASETS.map((item) => {
              const status = downloadStatuses[item.id];
              const isDownloading = downloadingItems.has(item.id);
              return (
                <DownloadRow
                  key={item.id}
                  title={item.title}
                  subtitle={formatLastSynced(status)}
                  isDownloaded={status?.isDownloaded ?? false}
                  isDownloading={isDownloading}
                  disabled={rowsDisabled || !isRowReady(status)}
                  colors={colors}
                  onDownload={() => handleDownload(item.id, item.download)}
                  onDelete={() =>
                    handleDelete(item.title, item.id, () => clearOfflineCache(item.cacheKey))
                  }
                />
              );
            })}
          </View>
        </View>
      </ScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    gap: 20,
  },
  section: {
    gap: 10,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "600",
  },
  card: {
    borderRadius: 12,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
  },
  emptyRow: {
    paddingHorizontal: 16,
    paddingVertical: 20,
  },
  emptyText: {
    fontSize: 14,
  },
  retry: {
    alignSelf: "flex-start",
    marginTop: 12,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  headerButton: {
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
});
