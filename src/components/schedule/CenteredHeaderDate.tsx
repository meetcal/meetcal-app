import { ThemedText } from "@/components/ui/ThemedText";
import { useAppColors } from "@/hooks/useAppColors";
import { useUsableWidth } from "@/hooks/useScreenInsets";
import React from "react";
import { StyleSheet, View } from "react-native";

export function CenteredHeaderDate({ children }: { children: string }) {
  const colors = useAppColors();
  const width = useUsableWidth();
  return (
    <View style={[styles.headerDate, { width }]}>
      <ThemedText style={[styles.headerDateText, { color: colors.text }]}>
        {children}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  headerDate: {
    alignItems: "center",
  },
  headerDateText: {
    fontSize: 17,
    fontWeight: "600",
  },
});
