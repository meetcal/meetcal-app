import { usePathname } from "expo-router";
import React, { useEffect, useState } from "react";
import { AccessibilityInfo, BackHandler, Image, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { PolicyLink } from "@/components/legal/PolicyLink";
import { Button } from "@/components/ui/Button";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { ThemedText } from "@/components/ui/ThemedText";
import { MODAL_CARD_MAX_WIDTH, Radius, Spacing, Type } from "@/constants/Layout";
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
    <View style={styles.fill}>
      <View style={styles.fill} accessibilityElementsHidden={isShown} importantForAccessibility={isShown ? "no-hide-descendants" : "auto"}>
        {children}
      </View>
      {isShown && <PolicyAgreement onAgree={agree} />}
    </View>
  );
}

function PolicyAgreement({ onAgree }: { onAgree: () => void }) {
  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  const { signOutNow, isSigningOut } = useSignOut();
  const [isChecked, setIsChecked] = useState(false);
  const [isMissing, setIsMissing] = useState(false);
  const outline = isMissing ? colors.danger : colors.secondaryText;

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => subscription.remove();
  }, []);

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
    <ScrollView
      testID="policy-agreement"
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
          Finish Creating Your Account
        </ThemedText>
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
      </View>
    </ScrollView>
  );
}

const BOX_SIZE = 24;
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
