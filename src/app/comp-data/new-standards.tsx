import { SLIDE_IN_FROM_RIGHT, stackHeaderOptions } from "@/lib/stack-header-options";
import { DataTable, dataTableStyles } from "@/components/ui/DataTable";
import { FilterBar } from "@/components/ui/FilterBar";
import { SubscriptionGate } from "@/components/ui/SubscriptionGate";
import { ThemedText } from "@/components/ui/ThemedText";
import { ThemedView } from "@/components/ui/ThemedView";
import { GenericFilterModal } from "@/components/ui/filters";
import { useAppColors } from "@/hooks/useAppColors";
import { useFilterState } from "@/hooks/useFilterState";
import { useRouteFilterKey } from "@/hooks/useRouteFilterKey";
import { DEEP_LINKS } from "@/utils/deepLinks";
import { useMutableResource } from "@/hooks/useMutableResource";
import { selectStandards, STANDARDS_FILTER_SECTIONS } from "@/lib/comp-data-filters";
import { standardsResource } from "@/lib/database/fetch-standards";
import { filterSummary } from "@/lib/filter-summary";
import { formatAgeGroupLabel } from "@/lib/sortAgeGroups";
import { EMPTY_STANDARDS, StandardsFilters } from "@/types/standards";
import { Stack, useLocalSearchParams } from "expo-router";
import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";
import { formatReferenceKg } from "@/lib/reference-values";


export default function NewStandardsScreen() {
  return (
    <SubscriptionGate>
      <NewStandardsScreenContent />
    </SubscriptionGate>
  );
}

function NewStandardsScreenContent() {
  const screenInsets = useScreenHorizontalInsets();
  const colors = useAppColors();
  const routeParams = useLocalSearchParams<{
    gender?: string;
    ageGroup?: string;
  }>();
  const defaultFilters = useMemo<StandardsFilters>(
    () => ({
      gender: routeParams.gender || "men",
      ageGroup: routeParams.ageGroup || "senior",
    }),
    [routeParams.ageGroup, routeParams.gender],
  );
  const filterResetKey = useRouteFilterKey(DEEP_LINKS.standards, [
    routeParams.gender,
    routeParams.ageGroup,
  ]);
  const { filters, openFilters, filterModalProps } = useFilterState<StandardsFilters>({
    defaultFilters,
    resetKey: filterResetKey,
  });

  const {
    data: allStandards,
    isInitialLoading,
    error: fetchError,
    refresh: retry,
  } = useMutableResource({
    resource: standardsResource,
    screen: "new-standards",
    params: [] as const,
    initialData: EMPTY_STANDARDS,
  });

  const standardsData = useMemo(
    () => selectStandards(allStandards, filters),
    [allStandards, filters],
  );

  const getFilterDisplayText = () => {
    const genderText = filters.gender === "men" ? "Men" : "Women";
    return filterSummary(
      [genderText, formatAgeGroupLabel(filters.ageGroup)],
      "All standards",
    );
  };

  return (
    <ThemedView
      style={[styles.container, { backgroundColor: colors.background }, screenInsets]}
    >
      <Stack.Screen
        options={{
          ...stackHeaderOptions(colors),
          ...SLIDE_IN_FROM_RIGHT,
          title: "A/B Standards",
        }}
      />

      <FilterBar
        displayText={getFilterDisplayText()}
        onPress={openFilters}
      />

      <DataTable
        columns={[
          { label: "Weight Class", flex: 2 },
          { label: "A" },
          { label: "B" },
        ]}
        data={standardsData}
        keyExtractor={(record) => record.weightClass}
        loading={isInitialLoading}
        subject="Standards Table"
        error={fetchError}
        onRetry={retry}
        emptyMessage="No standards found for the selected filters."
        renderRow={(record, index) => (
          <View
            style={[
              dataTableStyles.row,
              index < standardsData.length - 1 && {
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderBottomColor: colors.border,
              },
            ]}
          >
            <ThemedText style={[dataTableStyles.cell, { flex: 2 }]}>
              {record.weightClass}
            </ThemedText>
            <ThemedText style={dataTableStyles.cell}>
              {formatReferenceKg(record.a)}
            </ThemedText>
            <ThemedText style={dataTableStyles.cell}>
              {formatReferenceKg(record.b)}
            </ThemedText>
          </View>
        )}
      />

      <GenericFilterModal
        {...filterModalProps}
        sections={STANDARDS_FILTER_SECTIONS}
        resultCount={(modalTempFilters) =>
          selectStandards(allStandards, modalTempFilters).length
        }
        resultLabel="standards"
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
