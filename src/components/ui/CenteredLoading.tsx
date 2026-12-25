import { LoadingLabel } from "@/components/ui/LoadingLabel";
import { Spacing, Type } from "@/constants/Layout";
import { useAppColors } from "@/hooks/useAppColors";
import React from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

export function CenteredLoading({ label }: { label: string }) {
  const colors = useAppColors();
  return (
    <View style={styles.container}>
      <ActivityIndicator size="large" color={colors.link} />
      <LoadingLabel label={label} style={[styles.label, { color: colors.secondaryText }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: Spacing.xl,
    gap: Spacing.lg,
  },
  label: {
    ...Type.body,
    textAlign: "center",
  },
});
