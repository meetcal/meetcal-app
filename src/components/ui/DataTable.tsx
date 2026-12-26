import { LoadFailureState } from "@/components/ui/LoadFailureState";
import { LoadingLabel } from "@/components/ui/LoadingLabel";
import { TableValue } from "@/components/ui/TableText";
import { ThemedText } from "@/components/ui/ThemedText";
import { useAppColors } from "@/hooks/useAppColors";
import { useIsOffline } from "@/hooks/useIsOffline";
import { FlashList } from "@shopify/flash-list";
import React, { useCallback } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Palette } from "@/constants/Palette";

export interface DataTableColumn {
  label: string;
  flex?: number;
  width?: number | string;
  headerStyle?: object;
}

interface DataTableProps<T> {
  columns: DataTableColumn[];
  data: T[];
  renderRow: (item: T, index: number) => React.ReactNode;
  keyExtractor: (item: T, index: number) => string;
  loading?: boolean;
  subject: string;
  error?: string | null;
  onRetry: () => void;
  emptyMessage?: string;
  loadingContent?: React.ReactNode;
  scrollViewProps?: object;
  testID?: string;
  virtualized?: boolean;
}

export function DataTable<T>({
  columns,
  data,
  renderRow,
  keyExtractor,
  loading,
  subject,
  error = null,
  onRetry,
  emptyMessage = "No data available.",
  loadingContent,
  scrollViewProps,
  testID = "data-table",
  virtualized = false,
}: DataTableProps<T>) {
  const colors = useAppColors();
  const { isOffline } = useIsOffline();
  const hasFailed = error !== null;
  const state = loading ? "loading" : hasFailed ? "error" : data.length > 0 ? "rows" : "empty";
  const hasRows = state === "rows";
  const stateTestID = `${testID}-${state}`;

  const renderItem = useCallback(
    ({ item, index }: { item: T; index: number }) => (
      <>{renderRow(item, index)}</>
    ),
    [renderRow],
  );

  const header = (
    <View style={[styles.headerRow, { borderBottomColor: colors.border }]}>
      {columns.map((col, i) => (
        <TableValue
          key={col.label + i}
          style={[
            styles.headerCell,
            col.flex != null ? { flex: col.flex } : undefined,
            col.width != null ? { width: col.width, flex: 0 } : undefined,
            col.headerStyle,
          ]}
        >
          {col.label}
        </TableValue>
      ))}
    </View>
  );

  const status = (
    <>
      {loading &&
        (loadingContent || (
          <LoadingLabel style={styles.loadingText} />
        ))}

      {hasFailed && !loading && (
        <LoadFailureState
          subject={subject}
          isOffline={isOffline}
          error={error}
          onRetry={onRetry}
          style={styles.failure}
        />
      )}

      {!loading && !hasFailed && data.length === 0 && (
        <ThemedText style={[styles.emptyText, { color: colors.secondaryText }]}>
          {emptyMessage}
        </ThemedText>
      )}
    </>
  );

  if (virtualized) {
    return (
      <View
        style={[styles.scrollView, styles.scrollContent]}
        testID={stateTestID}
      >
        <View
          style={[
            styles.card,
            hasRows ? styles.cardFill : undefined,
            { backgroundColor: colors.card },
          ]}
        >
          {header}
          {status}
          {hasRows ? (
            <FlashList
              data={data}
              keyExtractor={keyExtractor}
              renderItem={renderItem}
              extraData={colors}
              contentInsetAdjustmentBehavior="automatic"
              {...scrollViewProps}
            />
          ) : null}
        </View>
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.scrollView}
      testID={stateTestID}
      contentContainerStyle={styles.scrollContent}
      contentInsetAdjustmentBehavior="automatic"
      {...scrollViewProps}
    >
      <View style={[styles.card, { backgroundColor: colors.card }]}>
        {header}
        {status}

        {hasRows &&
          data.map((item, index) => (
            <React.Fragment key={keyExtractor(item, index)}>
              {renderRow(item, index)}
            </React.Fragment>
          ))}
      </View>
    </ScrollView>
  );
}

/* oxlint-disable react-native/no-unused-styles -- callers outside this file read dataTableStyles */
export const dataTableStyles = StyleSheet.create({
  row: {
    flexDirection: "row" as const,
    padding: 16,
  },
  cell: {
    flex: 1,
    fontSize: 17,
    paddingRight: 4,
  },
});
/* oxlint-enable react-native/no-unused-styles -- the rest of the file uses its own styles */

const styles = StyleSheet.create({
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
  },
  cardFill: {
    flex: 1,
  },
  card: {
    borderRadius: 12,
    overflow: "hidden",
    shadowColor: Palette.shadow,
    shadowOffset: {
      width: 0,
      height: 1,
    },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 2,
  },
  headerRow: {
    flexDirection: "row",
    padding: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    backgroundColor: Palette.tableHeaderTint,
  },
  headerCell: {
    flex: 1,
    fontSize: 15,
    paddingRight: 4,
    fontWeight: "600",
  },
  loadingText: {
    textAlign: "center",
    marginTop: 16,
    marginBottom: 16,
  },
  failure: {
    flex: 0,
  },
  emptyText: {
    textAlign: "center",
    marginTop: 16,
    marginBottom: 16,
  },
});
