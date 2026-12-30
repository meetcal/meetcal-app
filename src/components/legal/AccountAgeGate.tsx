import { useUser } from "@clerk/expo";
import { usePathname, useRouter } from "expo-router";
import React, { useEffect } from "react";
import { Platform, StyleSheet } from "react-native";

import { CoveredApp, CoveringScreen } from "@/components/legal/CoveringScreen";
import { Button } from "@/components/ui/Button";
import { ThemedText } from "@/components/ui/ThemedText";
import { useAccountSheet } from "@/components/profile/useAccountSheet";
import { useAppColors } from "@/hooks/useAppColors";
import { useIsUnder13 } from "@/hooks/useKnownAge";
import { useSignOut } from "@/hooks/useSignOut";
import { subscriptionManagementUrl } from "@/lib/account-deletion";
import { PAYWALL_PATH } from "@/lib/premium-intent";
import { FEEDBACK_EMAIL } from "@/lib/profile-actions";
import { ACCOUNT_AGE_TITLE, OPEN_TO_EVERYONE, UNDER_13_BLOCKED, UNDER_13_PARENT, UNDER_13_SUBSCRIPTION } from "@/lib/under-13-copy";
import { DEFAULT_ORIGIN } from "@/utils/returnToOrigin";
import { openWebLink } from "@/utils/openWebLink";

export function AccountAgeGate({ children }: { children: React.ReactNode }) {
  const { user } = useUser();
  const isUnder13 = useIsUnder13();
  const router = useRouter();
  const isOnPaywall = usePathname() === PAYWALL_PATH;
  const isShown = isUnder13 && Boolean(user);
  const { accountDeletionConfirmed, accountSheet } = useAccountSheet(user?.id);

  useEffect(() => {
    if (isShown && isOnPaywall) router.dismissTo(DEFAULT_ORIGIN);
  }, [isShown, isOnPaywall, router]);

  return (
    <>
      <CoveredApp isCovered={isShown} cover={<AccountBlocked onDelete={accountDeletionConfirmed} />}>
        {children}
      </CoveredApp>
      {accountSheet}
    </>
  );
}

function AccountBlocked({ onDelete }: { onDelete: () => void }) {
  const colors = useAppColors();
  const { signOutNow, isSigningOut } = useSignOut();

  return (
    <CoveringScreen testID="account-age-block" title={ACCOUNT_AGE_TITLE}>
      <ThemedText style={styles.text}>{UNDER_13_BLOCKED} {OPEN_TO_EVERYONE}</ThemedText>
      <ThemedText style={styles.text}>{UNDER_13_SUBSCRIPTION}</ThemedText>
      <ThemedText style={styles.text}>
        {UNDER_13_PARENT}{" "}
        <ThemedText accessibilityRole="link" style={{ color: colors.link }} onPress={() => openWebLink(`mailto:${FEEDBACK_EMAIL}`)}>
          {FEEDBACK_EMAIL}
        </ThemedText>
        .
      </ThemedText>
      <Button
        testID="account-age-sign-out"
        title="Sign Out"
        size="lg"
        fullWidth
        loading={isSigningOut}
        onPress={signOutNow}
      />
      <Button
        testID="account-age-subscription"
        title="Manage Subscription"
        variant="secondary"
        size="lg"
        fullWidth
        onPress={() => openWebLink(subscriptionManagementUrl(Platform.OS))}
      />
      <Button
        testID="account-age-delete"
        title="Delete Your Account"
        variant="destructive"
        size="lg"
        fullWidth
        onPress={onDelete}
      />
    </CoveringScreen>
  );
}

const styles = StyleSheet.create({
  text: {
    textAlign: "center",
  },
});
