import { EmptyState } from "@/components/ui/EmptyState";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { LoadFailureState } from "@/components/ui/LoadFailureState";
import type { AppColors } from "@/hooks/useAppColors";
import type { LoadFailure } from "@/lib/load-failure";
import React from "react";
import { StyleSheet } from "react-native";

export function StartListEmptyState({
  loadFailure,
  isFiltering,
  onRetry,
  onClearFilters,
  colors,
}: {
  loadFailure: LoadFailure | null;
  isFiltering: boolean;
  onRetry: () => void;
  onClearFilters: () => void;
  colors: AppColors;
}) {
  if (loadFailure && !isFiltering) {
    return (
      <LoadFailureState
        style={styles.listEmpty}
        subject="start list"
        isOffline={loadFailure === "offline"}
        onRetry={onRetry}
        icon={
          <IconSymbol
            name={loadFailure === "offline" ? "wifi.slash" : "arrow.clockwise"}
            size={44}
            color={colors.secondaryText}
          />
        }
      />
    );
  }
  return (
    <EmptyState
      style={styles.listEmpty}
      icon={
        <IconSymbol
          name={isFiltering ? "magnifyingglass" : "list.bullet"}
          size={44}
          color={colors.secondaryText}
        />
      }
      title={isFiltering ? "No Athletes Match Your Filters" : "No Athletes Yet"}
      message={
        isFiltering
          ? "Try adjusting or clearing your filters to see more athletes."
          : "Athletes will appear here once the start list is published."
      }
      actionLabel={isFiltering ? "Clear Filters" : undefined}
      onActionPress={isFiltering ? onClearFilters : undefined}
    />
  );
}

const styles = StyleSheet.create({
  listEmpty: {
    paddingTop: 64,
  },
});
