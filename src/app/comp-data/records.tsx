import { genderOr } from "@/lib/gender";
import { SLIDE_IN_FROM_RIGHT, stackHeaderOptions } from "@/lib/stack-header-options";
import { RecordsTable } from "@/components/comp-data/RecordsTable";
import { FilterBar } from "@/components/ui/FilterBar";
import { SubscriptionGate } from "@/components/ui/SubscriptionGate";
import { ThemedView } from "@/components/ui/ThemedView";
import { FilterSection, GenericFilterModal } from "@/components/ui/filters";
import { logged } from "@/lib/device-storage";
import { bugsAsFailures } from "@/lib/effects";
import { useAgeGroupsByKey } from "@/hooks/useAgeGroupsByKey";
import { useAppColors } from "@/hooks/useAppColors";
import { useFilterState } from "@/hooks/useFilterState";
import { useMutableResource } from "@/hooks/useMutableResource";
import {
  DEFAULT_RECORD_FEDERATION,
  federationRecordsResource,
  ageGroupsOfFederation,
  recordFederations,
} from "@/lib/database/fetch-records";
import { ageGroupOptions, GENDER_SECTION, pickOption } from "@/lib/comp-data-filters";
import { filterSummary } from "@/lib/filter-summary";
import { formatAgeGroupLabel, sortAgeGroups } from "@/lib/sortAgeGroups";
import { RecordsFilters, Gender, RecordsData, WeightClassRecord } from "@/types/records";
import * as Effect from "effect/Effect";
import { Stack } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { StyleSheet } from "react-native";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";

const EMPTY_RECORDS_DATA: RecordsData = {};

export default function RecordsScreen() {
  return (
    <SubscriptionGate>
      <RecordsScreenContent />
    </SubscriptionGate>
  );
}

function RecordsScreenContent() {
  const screenInsets = useScreenHorizontalInsets();
  const colors = useAppColors();
  const { ageGroupsByKey: ageGroupsByFederation, requestAgeGroups } =
    useAgeGroupsByKey(ageGroupsOfFederation, "");
  const [federations, setFederations] = useState<string[]>([
    DEFAULT_RECORD_FEDERATION,
  ]);

  useEffect(() => {
    const load = Effect.runFork(
      recordFederations.pipe(
        Effect.map(setFederations),
        bugsAsFailures,
        Effect.catch(logged("Failed to fetch record federations")),
      ),
    );
    return () => load.interruptUnsafe();
  }, []);

  const {
    filters,
    setFilters,
    openFilters,
    filterModalProps,
  } = useFilterState<RecordsFilters>({
    defaultFilters: { federation: "", gender: "Men", ageGroup: "" },
    onReset: () => ({
      federation: DEFAULT_RECORD_FEDERATION,
      gender: "Men" as Gender,
      ageGroup: "Senior",
    }),
  });

  const recordsParams = useMemo<[string] | null>(
    () => (filters.federation ? [filters.federation] : null),
    [filters.federation],
  );
  const {
    data: allRecords,
    isInitialLoading: loading,
    error: fetchError,
    refresh: retry,
  } = useMutableResource({
    resource: federationRecordsResource,
    screen: "records",
    params: recordsParams,
    initialData: EMPTY_RECORDS_DATA,
  });

  useEffect(() => {
    if (filters.federation) {
      return;
    }

    const defaults = {
      federation: DEFAULT_RECORD_FEDERATION,
      gender: "Men" as Gender,
      ageGroup: "Senior",
    };
    setFilters(defaults);
  }, [filters.federation, setFilters]);

  const ageGroupsForFederation = useMemo(
    () => sortAgeGroups(Object.keys(allRecords)),
    [allRecords],
  );

  useEffect(() => {
    const ageGroup = pickOption(filters.ageGroup, ageGroupsForFederation);
    if (!filters.federation || ageGroup === filters.ageGroup) return;
    setFilters((prev) => ({ ...prev, ageGroup }));
  }, [
    ageGroupsForFederation,
    filters.ageGroup,
    filters.federation,
    setFilters,
  ]);

  const displayAgeGroup = pickOption(filters.ageGroup, ageGroupsForFederation);

  const currentRecords = useMemo<WeightClassRecord[]>(() => {
    return allRecords[displayAgeGroup]?.[genderOr(filters.gender, "Men")] ?? [];
  }, [allRecords, displayAgeGroup, filters.gender]);

  const getFilterDisplayText = () => {
    const fed = filters.federation || DEFAULT_RECORD_FEDERATION;
    const gen = filters.gender === "Men" ? "Men" : "Women";
    const age = formatAgeGroupLabel(displayAgeGroup) || "Senior";
    return filterSummary([fed, gen, age], "All records");
  };

  const buildFilterSections = React.useCallback(
    (modalTempFilters: Record<string, string>): FilterSection[] => {
      const selectedFederation =
        modalTempFilters.federation || filters.federation || "";

      if (selectedFederation !== filters.federation) {
        requestAgeGroups(selectedFederation);
      }

      const modalAgeGroups =
        selectedFederation === filters.federation
          ? ageGroupsForFederation
          : ageGroupsByFederation[selectedFederation] ?? [];

      return [
        {
          id: "federation",
          title: "Federation",
          options: federations.map((fed) => ({
            value: fed,
            label: fed,
          })),
        },
        GENDER_SECTION,
        {
          id: "ageGroup",
          title: "Age Group",
          options: ageGroupOptions(modalAgeGroups),
          dependsOn: ["federation"],
        },
      ];
    },
    [
      ageGroupsByFederation,
      ageGroupsForFederation,
      federations,
      filters.federation,
      requestAgeGroups,
    ],
  );

  return (
    <ThemedView
      style={[styles.container, { backgroundColor: colors.background }, screenInsets]}
    >
      <Stack.Screen
        options={{
          ...stackHeaderOptions(colors),
          ...SLIDE_IN_FROM_RIGHT,
          title: `Records`,
        }}
      />

      <FilterBar
        displayText={getFilterDisplayText()}
        onPress={openFilters}
      />

      <RecordsTable
        records={currentRecords}
        rowKeyPrefix={`${filters.federation}-${displayAgeGroup}-${filters.gender}`}
        loading={loading}
        subject="Records Table"
        error={fetchError}
        onRetry={retry}
        emptyMessage={`No ${filters.federation} records available for ${filters.gender === "Men" ? "men" : "women"} in the ${formatAgeGroupLabel(displayAgeGroup) || "selected"} age group.`}
      />

      <GenericFilterModal
        {...filterModalProps}
        sections={buildFilterSections}
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
