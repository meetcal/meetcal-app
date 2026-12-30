import { usePathname } from "expo-router";
import React, { useState } from "react";
import { AccessibilityInfo, Platform, Pressable, StyleSheet, View } from "react-native";

import { CoveredApp, CoveringScreen } from "@/components/legal/CoveringScreen";
import { PolicyLink } from "@/components/legal/PolicyLink";
import { Button } from "@/components/ui/Button";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { ThemedText } from "@/components/ui/ThemedText";
import { Radius, Spacing } from "@/constants/Layout";
import { Palette } from "@/constants/Palette";
import { useAppColors } from "@/hooks/useAppColors";
import { usePolicyAgreement } from "@/hooks/usePolicyAgreement";
import { useSignOut } from "@/hooks/useSignOut";
import { PAYWALL_PATH } from "@/lib/premium-intent";

export const POLICY_AGREEMENT =
  "By creating an account, I agree to the MeetCal Terms of Use and acknowledge the MeetCal Privacy Policy.";

const MISSING = "Check the box to continue.";

export function PolicyAgreementGate({ children }: { children: React.ReactNode }) {
  const { isDue, agree } = usePolicyAgreement();
  const isShown = usePathname() !== PAYWALL_PATH && isDue;
  return (
    <CoveredApp isCovered={isShown} cover={<PolicyAgreement onAgree={agree} />}>
      {children}
    </CoveredApp>
  );
}

function PolicyAgreement({ onAgree }: { onAgree: () => void }) {
  const colors = useAppColors();
  const { signOutNow, isSigningOut } = useSignOut();
  const [isChecked, setIsChecked] = useState(false);
  const [isMissing, setIsMissing] = useState(false);
  const outline = isMissing ? colors.danger : colors.secondaryText;

  const toggle = () => {
    setIsMissing(false);
    setIsChecked((checked) => !checked);
  };

  const finish = () => {
    if (isChecked) {
      onAgree();
      return;
    }
    setIsMissing(true);
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(MISSING);
  };

  return (
    <CoveringScreen testID="policy-agreement" title="Finish Creating Your Account">
      <View style={styles.agreement}>
        <Pressable
          testID="policy-agreement-box"
          accessibilityRole="checkbox"
          accessibilityLabel={POLICY_AGREEMENT}
          accessibilityState={{ checked: isChecked }}
          hitSlop={Spacing.md}
          onPress={toggle}
          style={[styles.box, { borderColor: isChecked ? colors.link : outline }, isChecked && { backgroundColor: colors.link }]}
        >
          {isChecked && <IconSymbol name="checkmark" size={14} color={Palette.white} />}
        </Pressable>
        <View style={styles.sentence}>
          <ThemedText onPress={toggle}>
            By creating an account, I agree to the <PolicyLink policy="terms" /> and acknowledge the <PolicyLink policy="privacy" />.
          </ThemedText>
          {isMissing && (
            <ThemedText testID="policy-agreement-missing" accessibilityLiveRegion="polite" style={{ color: colors.danger }}>
              {MISSING}
            </ThemedText>
          )}
        </View>
      </View>
      <Button
        testID="policy-agreement-continue"
        title="Continue"
        size="lg"
        fullWidth
        onPress={finish}
      />
      <Button
        testID="policy-agreement-sign-out"
        title="Sign Out"
        variant="secondary"
        size="lg"
        fullWidth
        loading={isSigningOut}
        onPress={signOutNow}
      />
    </CoveringScreen>
  );
}

const BOX_SIZE = 24;

const styles = StyleSheet.create({
  agreement: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: Spacing.md,
    marginBottom: Spacing.md,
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
    flex: 1,
    gap: Spacing.xs,
  },
});
