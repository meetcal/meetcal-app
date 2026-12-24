import { ThemedText } from "@/components/ui/ThemedText";
import { Colors } from "@/constants/Colors";
import { useExpandedRow, useSetExpandedId } from "@/contexts/ExpandedIdContext";
import type { LiftResult } from "@/data/types/athletes";
import { formatReferenceKg } from "@/lib/reference-values";
import { athleteSummaryLine, startListAthleteKey } from "@/lib/start-list-utils";
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";

export const StartListAthleteRow = React.memo(function StartListAthleteRow({
  athlete,
  currentTheme,
}: {
  athlete: LiftResult;
  currentTheme: "light" | "dark";
}) {
  const colors = Colors[currentTheme];
  const key = startListAthleteKey(athlete);
  const { isExpanded: isSelected } = useExpandedRow(key);
  const select = useSetExpandedId();

  return (
    <Pressable
      testID="start-list-athlete-row"
      onPress={() => select(key)}
      accessibilityRole="button"
      accessibilityState={{ selected: isSelected }}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: isSelected ? colors.selectedRow : pressed ? colors.pressed : colors.card },
      ]}
    >
      <View style={styles.text}>
        <ThemedText style={styles.name} numberOfLines={1}>
          {athlete.name}
        </ThemedText>
        <ThemedText
          style={[styles.detail, { color: isSelected ? colors.text : colors.secondaryText }]}
          numberOfLines={1}
        >
          {athleteSummaryLine(athlete)}
        </ThemedText>
      </View>
      <ThemedText style={styles.entryTotal}>{formatReferenceKg(athlete.entryTotal)}</ThemedText>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    marginBottom: 8,
  },
  text: {
    flex: 1,
  },
  name: {
    fontSize: 16,
    lineHeight: 21,
  },
  detail: {
    fontSize: 13,
    lineHeight: 18,
  },
  entryTotal: {
    fontSize: 15,
    fontWeight: "500",
  },
});
