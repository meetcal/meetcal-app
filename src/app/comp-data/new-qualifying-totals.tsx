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
import {
  EMPTY_QUALIFYING_TOTALS,
  QualifyingTotalCategories,
  qualifyingTotalCategoriesResource,
  qualifyingTotalsForEventResource,
} from "@/lib/database/fetch-qualifying-totals";
import {
  defaultQualifyingEvent,
  pickOption,
  qualifyingAgeGroups,
  qualifyingTotalsFilterSections,
  selectQualifyingTotals,
} from "@/lib/comp-data-filters";
import { filterSummary } from "@/lib/filter-summary";
import { formatAgeGroupLabel } from "@/lib/sortAgeGroups";
import { QualifyingTotalsFilters } from "@/types/qual_totals";
import { Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";

const EMPTY_CATEGORIES: QualifyingTotalCategories = { events: [], ageGroupsByEvent: {} };

export default function QualifyingTotalsScreen() {
  return (
    <SubscriptionGate>
      <QualifyingTotalsScreenContent />
    </SubscriptionGate>
  );
}

function QualifyingTotalsScreenContent() {
  const screenInsets = useScreenHorizontalInsets();
  const colors = useAppColors();
  const routeParams = useLocalSearchParams<{
    event?: string;
    gender?: string;
    ageGroup?: string;
  }>();
  const defaultFilters = useMemo<QualifyingTotalsFilters>(
    () => ({
      event: routeParams.event || "",
      gender: routeParams.gender || "Men",
      ageGroup: routeParams.ageGroup || "Senior",
    }),
    [routeParams.ageGroup, routeParams.event, routeParams.gender],
  );
  const filterResetKey = useRouteFilterKey(DEEP_LINKS.qualifyingTotals, [
    routeParams.event,
    routeParams.gender,
    routeParams.ageGroup,
  ]);
  const { filters, setFilters, openFilters, filterModalProps } = useFilterState<QualifyingTotalsFilters>({
    defaultFilters,
    resetKey: filterResetKey,
  });
  const {
    data: categories,
    isInitialLoading: areCategoriesLoading,
    error: categoriesError,
    refresh: retryCategories,
  } = useMutableResource({
    resource: qualifyingTotalCategoriesResource,
    params: [] as const,
    initialData: EMPTY_CATEGORIES,
  });
  const eventParams = useMemo<[string] | null>(
    () => (filters.event ? [filters.event] : null),
    [filters.event],
  );
  const {
    data: totalsData,
    isInitialLoading: areTotalsLoading,
    error: totalsError,
    refresh: retryTotals,
  } = useMutableResource({
    resource: qualifyingTotalsForEventResource,
    screen: "new-qualifying-totals",
    params: eventParams,
    initialData: EMPTY_QUALIFYING_TOTALS,
  });
  const isInitialLoading = filters.event ? areTotalsLoading : areCategoriesLoading;
  const fetchError = filters.event ? totalsError : categoriesError;
  const getFilterDisplayText = () =>
    filterSummary(
      [filters.event, filters.gender, formatAgeGroupLabel(filters.ageGroup)],
      "All qualifying totals",
    );

  const totals = useMemo(
    () => selectQualifyingTotals(totalsData, filters),
    [totalsData, filters],
  );

  useEffect(() => {
    if (categories.events.length === 0) return;

    const event = pickOption(
      filters.event,
      categories.events,
      defaultQualifyingEvent(categories.events),
    );
    const ageGroup = pickOption(filters.ageGroup, qualifyingAgeGroups(categories, event));
    if (event === filters.event && ageGroup === filters.ageGroup) return;

    setFilters((prev) => ({ ...prev, event, ageGroup }));
  }, [filters.ageGroup, filters.event, setFilters, categories]);

  return (
    <ThemedView
      style={[styles.container, { backgroundColor: colors.background }, screenInsets]}
    >
      <Stack.Screen
        options={{
          ...stackHeaderOptions(colors),
          ...SLIDE_IN_FROM_RIGHT,
          title: "Qualifying Totals",
        }}
      />

      <FilterBar
        displayText={getFilterDisplayText()}
        onPress={openFilters}
      />

      <DataTable
        columns={[
          { label: "Weight Class", flex: 2 },
          { label: "Total" },
        ]}
        data={totals}
        keyExtractor={(record) => record.bodyweightDivision}
        loading={isInitialLoading}
        subject="Qualifying Totals Table"
        error={fetchError}
        onRetry={filters.event ? retryTotals : retryCategories}
        renderRow={(record, index) => (
          <View
            style={[
              dataTableStyles.row,
              index < totals.length - 1 && {
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderBottomColor: colors.border,
              },
            ]}
          >
            <ThemedText style={[dataTableStyles.cell, { flex: 2 }]}>
              {record.bodyweightDivision}
            </ThemedText>
            <ThemedText style={dataTableStyles.cell}>
              {record.qt}
              kg
            </ThemedText>
          </View>
        )}
      />

      <GenericFilterModal
        {...filterModalProps}
        sections={(modalTempFilters) =>
          qualifyingTotalsFilterSections(categories, modalTempFilters.event || filters.event)
        }
        resultCount={(modalTempFilters) =>
          modalTempFilters.event === filters.event
            ? selectQualifyingTotals(totalsData, modalTempFilters).length
            : undefined
        }
        resultLabel="weight classes"
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
