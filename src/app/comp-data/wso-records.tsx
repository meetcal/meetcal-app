import { genderOr } from "@/lib/gender";
import { SLIDE_IN_FROM_RIGHT, stackHeaderOptions } from "@/lib/stack-header-options";
import { RecordsTable } from "@/components/comp-data/RecordsTable";
import { FilterBar } from "@/components/ui/FilterBar";
import { SubscriptionGate } from "@/components/ui/SubscriptionGate";
import { ThemedView } from "@/components/ui/ThemedView";
import { FilterSection, GenericFilterModal } from "@/components/ui/filters";
import { useAppColors } from "@/hooks/useAppColors";
import { useFilterState } from "@/hooks/useFilterState";
import { useMutableResource } from "@/hooks/useMutableResource";
import { useWSOAgeGroups } from "@/hooks/useWSOAgeGroups";
import {
  readRememberedWso,
  rememberWso,
  wsoListResource,
  wsoRecordsResource,
  wsoToShow,
} from "@/lib/database/fetch-wso-records";
import { filterSummary } from "@/lib/filter-summary";
import { formatAgeGroupLabel, sortAgeGroups } from "@/lib/sortAgeGroups";
import {
  Gender,
  RecordsData,
  WeightClassRecord,
} from "@/types/records";
import { WsoRecordsFilters } from "@/types/wso-records";
import { Stack } from "expo-router";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet } from "react-native";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";

const EMPTY_WSO_LIST: string[] = [];
const EMPTY_RECORDS_DATA: RecordsData = {};

export default function WSORecordsScreen() {
  return (
    <SubscriptionGate>
      <WSORecordsScreenContent />
    </SubscriptionGate>
  );
}

function WSORecordsScreenContent() {
  const screenInsets = useScreenHorizontalInsets();
  const colors = useAppColors();

  const {
    filters,
    setFilters,
    setTempFilters,
    openFilters,
    filterModalProps,
  } = useFilterState<WsoRecordsFilters>({
    defaultFilters: { wso: "", gender: "Men", ageGroup: "Senior" },
  });

  const {
    data: availableWSOs,
    isInitialLoading: isWSOLoading,
    error: wsoListError,
    refresh: retryWsoList,
  } = useMutableResource({
    resource: wsoListResource,
    params: [] as const,
    initialData: EMPTY_WSO_LIST,
  });

  const wsoParams = useMemo<[string, string, Gender] | null>(
    () =>
      filters.wso
        ? [filters.wso, filters.ageGroup, genderOr(filters.gender, "Men")]
        : null,
    [filters.ageGroup, filters.gender, filters.wso],
  );
  const {
    data: records,
    isInitialLoading: isRecordsLoading,
    error: recordsError,
    refresh: retryRecords,
  } = useMutableResource({
    resource: wsoRecordsResource,
    screen: "wso-records",
    params: wsoParams,
    initialData: EMPTY_RECORDS_DATA,
  });

  const rememberedIsUnread = useRef(false);
  const pickedInItsPlace = useRef<string | null>(null);
  const [remembered, setRemembered] = useState<{ wso: string | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    readRememberedWso()
      .then((wso) => {
        if (!cancelled) setRemembered({ wso });
      })
      .catch((error) => {
        console.warn("Could not read the remembered WSO", error);
        if (cancelled) return;
        rememberedIsUnread.current = true;
        setRemembered({ wso: null });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (remembered === null) return;
    const nextWSO = wsoToShow(filters.wso, remembered.wso, availableWSOs);
    if (!nextWSO || nextWSO === filters.wso) return;
    if (rememberedIsUnread.current) pickedInItsPlace.current = nextWSO;
    setFilters((prev) => ({ ...prev, wso: nextWSO }));
    setTempFilters((prev) => ({ ...prev, wso: nextWSO }));
  }, [availableWSOs, filters.wso, remembered, setFilters, setTempFilters]);

  useEffect(() => {
    if (!filters.wso || filters.wso === pickedInItsPlace.current) return;
    pickedInItsPlace.current = null;
    void rememberWso(filters.wso);
  }, [filters.wso]);

  const { ageGroupsByWSO, requestAgeGroups } = useWSOAgeGroups(filters.wso);
  const loadedAgeGroups: string[] | undefined = ageGroupsByWSO[filters.wso];

  useEffect(() => {
    const nextAgeGroup = loadedAgeGroups?.[0];
    if (!loadedAgeGroups || nextAgeGroup === undefined) return;
    if (loadedAgeGroups.includes(filters.ageGroup)) return;
    setFilters((prev) => ({ ...prev, ageGroup: nextAgeGroup }));
    setTempFilters((prev) => ({ ...prev, ageGroup: nextAgeGroup }));
  }, [loadedAgeGroups, filters.ageGroup, setFilters, setTempFilters]);

  const currentRecords = useMemo<WeightClassRecord[]>(() => {
    return (
      records[filters.ageGroup]?.[genderOr(filters.gender, "Men")] ?? []
    );
  }, [records, filters.ageGroup, filters.gender]);

  const getFilterDisplayText = () =>
    filterSummary(
      [filters.wso, filters.gender, formatAgeGroupLabel(filters.ageGroup)],
      "All WSO records",
    );

  const filterSections = React.useCallback(
    (modalTempFilters: Record<string, string>): FilterSection[] => {
      const selectedWSO = modalTempFilters.wso || filters.wso || "";
      requestAgeGroups(selectedWSO);

      const modalAgeGroups =
        ageGroupsByWSO[selectedWSO] ??
        (selectedWSO === filters.wso
          ? sortAgeGroups(Object.keys(records))
          : []);

      return [
        {
          id: "wso",
          title: "WSO",
          options: availableWSOs.map((wso: string) => ({ value: wso, label: wso })),
        },
        {
          id: "gender",
          title: "Gender",
          options: [
            { value: "Men", label: "Men" },
            { value: "Women", label: "Women" },
          ],
        },
        {
          id: "ageGroup",
          title: "Age Group",
          options: modalAgeGroups.map((ageGroup: string) => ({
            value: ageGroup,
            label: formatAgeGroupLabel(ageGroup),
          })),
          dependsOn: ["wso"],
        },
      ];
    },
    [ageGroupsByWSO, availableWSOs, filters.wso, records, requestAgeGroups],
  );

  return (
    <ThemedView
      style={[styles.container, { backgroundColor: colors.background }, screenInsets]}
    >
      <Stack.Screen
        options={{
          ...stackHeaderOptions(colors),
          ...SLIDE_IN_FROM_RIGHT,
          title: `WSO Records`,
        }}
      />

      <FilterBar
        displayText={getFilterDisplayText()}
        onPress={openFilters}
      />

      <RecordsTable
        records={currentRecords}
        rowKeyPrefix={`${filters.wso}-${filters.ageGroup}-${filters.gender}`}
        weightClassUnit="kg"
        loading={filters.wso ? isRecordsLoading : isWSOLoading || remembered === null}
        subject="WSO records table"
        error={filters.wso ? recordsError : wsoListError}
        onRetry={filters.wso ? retryRecords : retryWsoList}
        emptyMessage={`No ${filters.wso} records available for ${filters.gender} in the ${formatAgeGroupLabel(filters.ageGroup)} age group.`}
      />

      <GenericFilterModal
        {...filterModalProps}
        sections={filterSections}
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
