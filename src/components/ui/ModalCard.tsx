import { AppModal } from "@/components/ui/AppModal";
import { MaterialSurface } from "@/components/ui/MaterialSurface";
import { ToastHost } from "@/components/ui/Toast";
import { MODAL_CARD_MAX_WIDTH, Radius, Spacing } from "@/constants/Layout";
import { useAppColors } from "@/hooks/useAppColors";
import React from "react";
import { Pressable, type RefreshControlProps, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

type ModalCardProps = {
  visible: boolean;
  onClose: () => void;
  placement?: "center" | "bottom";
  closeOnBackdrop?: boolean;
  isTranslucent?: boolean;
  testID?: string;
  header?: React.ReactNode;
  footer?: React.ReactNode;
  refreshControl?: React.ReactElement<RefreshControlProps>;
  bodyKey?: React.Key;
  children: React.ReactNode;
};

export function ModalCard({
  visible,
  onClose,
  placement = "center",
  closeOnBackdrop = true,
  isTranslucent = false,
  testID,
  header,
  footer,
  refreshControl,
  bodyKey,
  children,
}: ModalCardProps) {
  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  const sidePadding = placement === "center" ? Spacing.xl : 0;

  return (
    <AppModal
      visible={visible}
      transparent
      animationType={placement === "center" ? "fade" : "slide"}
      onRequestClose={onClose}
      presentationStyle="overFullScreen"
      statusBarTranslucent
    >
      {(screenInsets) => (
        <>
          <View
            testID={testID && `${testID}-overlay`}
            style={[
              styles.overlay,
              placement === "center" ? styles.centered : styles.atBottom,
              {
                backgroundColor: colors.modalBackground,
                paddingLeft: sidePadding + screenInsets.paddingLeft,
                paddingRight: sidePadding + screenInsets.paddingRight,
              },
            ]}
          >
            <Pressable
              testID={testID && `${testID}-backdrop`}
              style={StyleSheet.absoluteFill}
              onPress={closeOnBackdrop ? onClose : undefined}
              accessible={false}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            />
            <View
              testID={testID}
              style={[
                styles.card,
                placement === "center"
                  ? styles.centeredCard
                  : [styles.bottomCard, { paddingBottom: Math.max(insets.bottom, Spacing.xl) }],
                !isTranslucent && { backgroundColor: colors.card },
              ]}
            >
              {isTranslucent && (
                <MaterialSurface
                  pointerEvents="none"
                  style={StyleSheet.absoluteFill}
                  fallbackColor={colors.card}
                  intensity={64}
                />
              )}
              {header}
              <ScrollView
                key={bodyKey}
                style={styles.body}
                alwaysBounceVertical={refreshControl !== undefined}
                refreshControl={refreshControl}
              >
                {children}
              </ScrollView>
              {footer}
            </View>
          </View>
          <ToastHost />
        </>
      )}
    </AppModal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    alignItems: "center",
  },
  centered: {
    justifyContent: "center",
    paddingVertical: Spacing.lg,
  },
  atBottom: {
    justifyContent: "flex-end",
  },
  card: {
    width: "100%",
    maxWidth: MODAL_CARD_MAX_WIDTH,
    overflow: "hidden",
  },
  body: {
    flexGrow: 0,
    flexShrink: 1,
  },
  centeredCard: {
    borderRadius: Radius.lg,
    maxHeight: "70%",
  },
  bottomCard: {
    borderTopLeftRadius: Radius.lg,
    borderTopRightRadius: Radius.lg,
    maxHeight: "80%",
  },
});
