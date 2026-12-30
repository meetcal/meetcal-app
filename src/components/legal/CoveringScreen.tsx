import React, { useEffect } from "react";
import { BackHandler, Image, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ThemedText } from "@/components/ui/ThemedText";
import { MODAL_CARD_MAX_WIDTH, Spacing, Type } from "@/constants/Layout";
import { useAppColors } from "@/hooks/useAppColors";

type CoveredAppProps = { cover: React.ReactNode; isCovered: boolean; children: React.ReactNode };

export function CoveredApp({ cover, isCovered, children }: CoveredAppProps) {
  return (
    <View style={styles.fill}>
      <View style={styles.fill} accessibilityElementsHidden={isCovered} importantForAccessibility={isCovered ? "no-hide-descendants" : "auto"}>
        {children}
      </View>
      {isCovered && cover}
    </View>
  );
}

type CoveringScreenProps = { testID: string; title: string; children: React.ReactNode };

export function CoveringScreen({ testID, title, children }: CoveringScreenProps) {
  const colors = useAppColors();
  const insets = useSafeAreaInsets();

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => subscription.remove();
  }, []);

  return (
    <ScrollView
      testID={testID}
      style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}
      contentContainerStyle={[
        styles.content,
        {
          paddingTop: insets.top + Spacing.xl,
          paddingBottom: insets.bottom + Spacing.xl,
          paddingLeft: insets.left + Spacing.xl,
          paddingRight: insets.right + Spacing.xl,
        },
      ]}
    >
      <View style={styles.column}>
        <Image source={require("@/assets/images/MeetCal-no-bg.png")} style={styles.icon} />
        <ThemedText accessibilityRole="header" style={styles.title}>
          {title}
        </ThemedText>
        {children}
      </View>
    </ScrollView>
  );
}

const ICON_SIZE = 64;

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    justifyContent: "center",
  },
  column: {
    width: "100%",
    maxWidth: MODAL_CARD_MAX_WIDTH,
    alignSelf: "center",
    gap: Spacing.lg,
  },
  icon: {
    width: ICON_SIZE,
    height: ICON_SIZE,
    alignSelf: "center",
  },
  title: {
    ...Type.subtitle,
    textAlign: "center",
    marginBottom: Spacing.sm,
  },
});
