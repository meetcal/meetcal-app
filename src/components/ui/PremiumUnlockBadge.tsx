import { IconSymbol } from "@/components/ui/IconSymbol";
import { ThemedText } from "@/components/ui/ThemedText";
import { Palette } from "@/constants/Palette";
import React from "react";
import { StyleSheet, View } from "react-native";

export function PremiumUnlockBadge() {
  return (
    <View style={styles.badge}>
      <IconSymbol name="lock" size={11} color={Palette.white} />
      <ThemedText style={styles.text}>Unlock with Premium</ThemedText>
      <IconSymbol name="chevron.right" size={11} color={Palette.white} />
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: Palette.systemBlue,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 8,
    marginTop: 4,
  },
  text: {
    color: Palette.white,
    fontSize: 13,
    fontWeight: "600",
  },
});
