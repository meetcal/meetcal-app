import { useAuth } from "@clerk/expo";
import { UserProfileView } from "@clerk/expo/native-components";
import React, { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppColors } from "@/hooks/useAppColors";
import { AppModal } from "@/components/ui/AppModal";
import { ThemedText } from "@/components/ui/ThemedText";
import { Spacing, Type } from "@/constants/Layout";
import { SHARED_SIGN_IN_WARNING } from "@/lib/account-deletion";

interface ClerkAccountModalProps {
  visible: boolean;
  onClose: () => void;
  onSignedOut: () => void;
}

export function ClerkAccountModal({ visible, onClose, onSignedOut }: ClerkAccountModalProps) {
  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  const { isSignedIn } = useAuth();
  const wasSignedIn = useRef(isSignedIn);

  useEffect(() => {
    const signedOutHere = visible && wasSignedIn.current === true && isSignedIn === false;
    wasSignedIn.current = isSignedIn;
    if (signedOutHere) {
      onClose();
      onSignedOut();
    }
  }, [visible, isSignedIn, onClose, onSignedOut]);

  return (
    <AppModal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      {(screenInsets) => (
        <View
          style={[
            styles.container,
            { backgroundColor: colors.background, paddingBottom: insets.bottom },
            screenInsets,
          ]}
        >
          <ThemedText style={[styles.warning, { color: colors.secondaryText }]}>{SHARED_SIGN_IN_WARNING}</ThemedText>
          <UserProfileView isDismissible onDismiss={onClose} style={styles.container} />
        </View>
      )}
    </AppModal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  warning: {
    ...Type.caption,
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg,
    paddingBottom: Spacing.sm,
  },
});
