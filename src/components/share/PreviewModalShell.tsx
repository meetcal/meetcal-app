import { ThemedText } from "@/components/ui/ThemedText";
import { ThemedView } from "@/components/ui/ThemedView";
import { useAppColors } from "@/hooks/useAppColors";
import React from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ToastHost } from "@/components/ui/Toast";
import { AppModal } from "@/components/ui/AppModal";

export function PreviewModalShell({
  visible,
  title,
  onClose,
  contentContainerStyle,
  children,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  contentContainerStyle?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  const androidTop = Math.max(insets.top, StatusBar.currentHeight ?? 0);

  return (
    <AppModal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      {(screenInsets) => (
        <>
          <ThemedView
            style={[styles.container, { backgroundColor: colors.background }, screenInsets]}
          >
            <View
              style={[
                styles.header,
                { borderBottomColor: colors.border },
                Platform.OS === "android" && {
                  paddingTop: androidTop + 24,
                  paddingBottom: 12,
                  minHeight: 64,
                },
              ]}
            >
              <ThemedText
                style={[styles.title, { color: colors.text }]}
                accessibilityRole="header"
              >
                {title}
              </ThemedText>
              <Pressable
                style={({ pressed }) => [
                  styles.doneButton,
                  Platform.OS === "android" && { top: androidTop + 13 },
                  pressed && { opacity: 0.7 },
                ]}
                onPress={onClose}
                accessibilityRole="button"
                hitSlop={8}
              >
                <ThemedText style={[styles.doneText, { color: colors.link }]}>
                  Done
                </ThemedText>
              </Pressable>
            </View>

            <ScrollView
              style={styles.scrollView}
              contentContainerStyle={contentContainerStyle}
            >
              {children}
            </ScrollView>
          </ThemedView>
          <ToastHost />
        </>
      )}
    </AppModal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    position: "relative",
  },
  title: {
    fontSize: 17,
    fontWeight: "600",
  },
  doneButton: {
    position: "absolute",
    right: 16,
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  doneText: {
    fontSize: 17,
    fontWeight: "600",
  },
  scrollView: {
    flex: 1,
  },
});
