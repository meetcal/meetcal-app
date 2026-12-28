import React from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { PolicyLink } from "@/components/legal/PolicyLink";
import { Button } from "@/components/ui/Button";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { ThemedText } from "@/components/ui/ThemedText";
import { Radius, Spacing, Type } from "@/constants/Layout";
import { Palette } from "@/constants/Palette";
import { useAppColors } from "@/hooks/useAppColors";

export const SIGN_UP_AGREEMENT =
  "By creating an account, I agree to the MeetCal Terms of Use and acknowledge the MeetCal Privacy Policy.";

type SignUpAgreementProps = {
  agreed: boolean;
  onToggle: () => void;
  onCreateAccount: () => void;
};

export function SignUpAgreement({ agreed, onToggle, onCreateAccount }: SignUpAgreementProps) {
  const colors = useAppColors();

  return (
    <View style={styles.container}>
      <View style={styles.agreement}>
        <Pressable
          testID="sign-up-agreement"
          accessibilityRole="checkbox"
          accessibilityLabel={SIGN_UP_AGREEMENT}
          accessibilityState={{ checked: agreed }}
          hitSlop={Spacing.md}
          onPress={onToggle}
          style={[styles.box, { borderColor: agreed ? colors.link : colors.secondaryText }, agreed && { backgroundColor: colors.link }]}
        >
          {agreed && <IconSymbol name="checkmark" size={14} color={Palette.white} />}
        </Pressable>
        <ThemedText style={styles.sentence} onPress={onToggle}>
          By creating an account, I agree to the <PolicyLink policy="terms" /> and acknowledge the <PolicyLink policy="privacy" />.
        </ThemedText>
      </View>
      <Button
        testID="create-account"
        title="Create Account"
        disabled={!agreed}
        fullWidth
        onPress={onCreateAccount}
      />
    </View>
  );
}

const BOX_SIZE = 22;

const styles = StyleSheet.create({
  container: {
    gap: Spacing.md,
  },
  agreement: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: Spacing.md,
  },
  box: {
    width: BOX_SIZE,
    height: BOX_SIZE,
    borderWidth: 2,
    borderRadius: Radius.sm / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  sentence: {
    ...Type.caption,
    flex: 1,
  },
});
