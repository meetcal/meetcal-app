import React from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { PolicyLink } from "@/components/legal/PolicyLink";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { ThemedText } from "@/components/ui/ThemedText";
import { Radius, Spacing, Type } from "@/constants/Layout";
import { Palette } from "@/constants/Palette";
import { useAppColors } from "@/hooks/useAppColors";

export const SIGN_UP_AGREEMENT =
  "By creating an account, I agree to the MeetCal Terms of Use and acknowledge the MeetCal Privacy Policy.";

type SignUpAgreementProps = {
  agreed: boolean;
  isMissing: boolean;
  onToggle: () => void;
};

export function SignUpAgreement({ agreed, isMissing, onToggle }: SignUpAgreementProps) {
  const colors = useAppColors();
  const outline = isMissing ? colors.danger : colors.secondaryText;

  return (
    <View style={styles.agreement}>
      <Pressable
        testID="sign-up-agreement"
        accessibilityRole="checkbox"
        accessibilityLabel={SIGN_UP_AGREEMENT}
        accessibilityState={{ checked: agreed }}
        hitSlop={Spacing.md}
        onPress={onToggle}
        style={[styles.box, { borderColor: agreed ? colors.link : outline }, agreed && { backgroundColor: colors.link }]}
      >
        {agreed && <IconSymbol name="checkmark" size={14} color={Palette.white} />}
      </Pressable>
      <ThemedText style={styles.sentence} onPress={onToggle}>
        By creating an account, I agree to the <PolicyLink policy="terms" /> and acknowledge the <PolicyLink policy="privacy" />.
      </ThemedText>
    </View>
  );
}

const BOX_SIZE = 24;

const styles = StyleSheet.create({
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
