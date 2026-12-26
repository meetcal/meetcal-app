import { SLIDE_IN_FROM_RIGHT, stackHeaderOptions } from "@/lib/stack-header-options";
import { DataTable } from "@/components/ui/DataTable";
import { FilterBar } from "@/components/ui/FilterBar";
import { SubscriptionGate } from "@/components/ui/SubscriptionGate";
import { TableName, TableValue } from "@/components/ui/TableText";
import { ThemedView } from "@/components/ui/ThemedView";
import { GenericFilterModal } from "@/components/ui/filters";
import { useAppColors } from "@/hooks/useAppColors";
import { useFilterState } from "@/hooks/useFilterState";
import { useRouteFilterKey } from "@/hooks/useRouteFilterKey";
import { DEEP_LINKS } from "@/utils/deepLinks";
import { useMutableResource } from "@/hooks/useMutableResource";
import {
  IntlRanking,
  intlRankingsResource,
} from "@/lib/database/fetchIntlRankings";
import { intlRankingsFilterSections } from "@/lib/comp-data-filters";
import {
  computeDefaultRankingFilters,
  filterIntlRankings,
} from "@/lib/rankings-filters";
import { filterSummary } from "@/lib/filter-summary";
import { RankingsFilters } from "@/types/rankings";
import { Stack, useLocalSearchParams } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";

const EMPTY_INTL_RANKINGS: IntlRanking[] = [];

export default function IntlRankingsScreen() {
  return (
    <SubscriptionGate>
      <IntlRankingsScreenContent />
    </SubscriptionGate>
  );
}

function IntlRankingsScreenContent() {
  const screenInsets = useScreenHorizontalInsets();
  const colors = useAppColors();
  const routeParams = useLocalSearchParams<{
    meet?: string;
    age_category?: string;
    gender?: string;
  }>();
  const defaultFilters = useMemo<RankingsFilters>(
    () => ({
      meet: routeParams.meet || "",
      ageCategory: routeParams.age_category || "",
      gender: routeParams.gender || "",
    }),
    [routeParams.age_category, routeParams.gender, routeParams.meet],
  );
  const hasRouteFilters = Boolean(
    defaultFilters.meet || defaultFilters.ageCategory || defaultFilters.gender,
  );
  const filterResetKey = useRouteFilterKey(DEEP_LINKS.intlRankings, [
    routeParams.meet,
    routeParams.age_category,
    routeParams.gender,
  ]);
  const {
    data: intlRankings,
    isInitialLoading: loading,
    error: fetchError,
    refresh: retry,
  } = useMutableResource({
    resource: intlRankingsResource,
    screen: "rankings",
    params: [] as const,
    initialData: EMPTY_INTL_RANKINGS,
  });

  const { filters, setFilters, openFilters, filterModalProps } = useFilterState<RankingsFilters>({
    defaultFilters,
    onReset: () => computeDefaultRankingFilters(intlRankings),
    resetKey: filterResetKey,
  });

  const [hasSetDefaultFilters, setHasSetDefaultFilters] = useState(hasRouteFilters);
  const [defaultsResetKey, setDefaultsResetKey] = useState(filterResetKey);
  if (defaultsResetKey !== filterResetKey) {
    setDefaultsResetKey(filterResetKey);
    if (!hasRouteFilters && intlRankings.length > 0) {
      setFilters(computeDefaultRankingFilters(intlRankings));
      setHasSetDefaultFilters(true);
    } else {
      setHasSetDefaultFilters(hasRouteFilters);
    }
  }
  useEffect(() => {
    if (!hasSetDefaultFilters && intlRankings.length > 0) {
      setFilters(computeDefaultRankingFilters(intlRankings));
      setHasSetDefaultFilters(true);
    }
    // oxlint-disable-next-line react/exhaustive-deps -- sets the default filters once, when the rankings first arrive
  }, [intlRankings.length, hasSetDefaultFilters]);

  const filteredRankings = useMemo(
    () => filterIntlRankings(intlRankings, filters),
    [intlRankings, filters],
  );

  const getFilterDisplayText = () =>
    filterSummary(
      [filters.meet, filters.ageCategory, filters.gender],
      "All rankings",
    );

  return (
    <ThemedView
      style={[styles.container, { backgroundColor: colors.background }, screenInsets]}
    >
      <Stack.Screen
        options={{
          ...stackHeaderOptions(colors),
          ...SLIDE_IN_FROM_RIGHT,
          title: `International Rankings`,
        }}
      />

      <FilterBar displayText={getFilterDisplayText()} onPress={openFilters} />

      <DataTable
        columns={[
          { label: "Name", width: "50%", headerStyle: styles.headerCell },
          { label: "Total", width: "25%", headerStyle: styles.headerCell },
          { label: "% of A", width: "25%", headerStyle: styles.headerCell },
        ]}
        data={filteredRankings}
        keyExtractor={(_ranking, index) => String(index)}
        loading={loading}
        subject="Rankings Table"
        error={fetchError}
        onRetry={retry}
        emptyMessage="No rankings available."
        renderRow={(ranking, index) => (
          <View
            style={[
              styles.row,
              index < filteredRankings.length - 1 && {
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderBottomColor: colors.border,
              },
            ]}
          >
            <TableName style={[styles.cell, { width: "50%" }]}>
              {ranking.name ?? ""}
            </TableName>
            <TableValue style={[styles.cell, { width: "25%" }]}>
              {ranking.total ?? ""}
            </TableValue>
            <TableValue style={[styles.cell, { width: "25%" }]}>
              {typeof ranking.percentA === "number"
                ? `${ranking.percentA.toFixed(2)}%`
                : ""}
            </TableValue>
          </View>
        )}
      />

      <GenericFilterModal
        {...filterModalProps}
        sections={(modalTempFilters) =>
          intlRankingsFilterSections(intlRankings, modalTempFilters.meet || filters.meet)
        }
        resultCount={(modalTempFilters) =>
          filterIntlRankings(intlRankings, modalTempFilters).length
        }
        resultLabel="rankings"
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  headerCell: {
    textAlign: "center",
    paddingHorizontal: 4,
  },
  cell: {
    fontSize: 17,
    textAlign: "center",
    paddingHorizontal: 4,
  },
});
