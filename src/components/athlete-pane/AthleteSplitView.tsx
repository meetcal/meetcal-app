import type { AthletePaneLayout } from "@/lib/athlete-pane";
import { useAppColors } from "@/hooks/useAppColors";
import React, { type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

export function AthleteSplitView({
  layout,
  pane,
  children,
}: {
  layout: AthletePaneLayout;
  pane: ReactNode;
  children: ReactNode;
}) {
  const colors = useAppColors();
  return (
    <View style={styles.columns}>
      <View style={layout.showsPane ? { width: layout.listWidth } : styles.fill}>{children}</View>
      {layout.showsPane ? (
        <View
          testID="athlete-pane"
          style={[styles.fill, styles.pane, { borderLeftColor: colors.borderBottom }]}
        >
          {pane}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  columns: {
    flex: 1,
    flexDirection: "row",
  },
  fill: {
    flex: 1,
  },
  pane: {
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
});
