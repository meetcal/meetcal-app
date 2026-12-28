import { stackHeaderOptions } from "@/lib/stack-header-options";
import { AnalyticsSetting } from "@/components/profile/AnalyticsSetting";
import { AndroidCalendarSetting } from "@/components/profile/AndroidCalendarSetting";
import { AutoUnsaveSetting } from "@/components/profile/AutoUnsaveSetting";
import { ClerkAccountModal } from "@/components/profile/ClerkAccountModal";
import { NotificationSettings } from "@/components/profile/NotificationSettings";
import { ListRow } from "@/components/ui/ListRow";
import { ThemedText } from "@/components/ui/ThemedText";
import { ThemedView } from "@/components/ui/ThemedView";
import { showToast } from "@/lib/toast";
import { useSelectedMeet } from "@/contexts/SelectedMeetContext";
import { useAccountSheetCleanup } from "@/hooks/useAccountSheetCleanup";
import { useAppColors } from "@/hooks/useAppColors";
import {
  ACCOUNT_DELETION_TITLE,
  accountDeletionMessage,
  subscriptionManagementUrl,
} from "@/lib/account-deletion";
import { authCacheCleared } from "@/lib/authCache";
import { cachedMeetDataCleared, clearCacheToast } from "@/lib/database/clear-cache";
import { attempting, bugsAsFailures, bugsReported } from "@/lib/effects";
import { failureToasted } from "@/lib/failure-toast";
import { logged } from "@/lib/device-storage";
import { alerted } from "@/lib/alerted";
import { PRIVACY_URL, TERMS_URL } from "@/lib/legal-links";
import { openWebLink } from "@/utils/openWebLink";
import { SUBMIT_MEET_ROUTE } from "@/lib/meet-submission";
import {
  feedbackMailtoUrl,
  NO_MAIL_APP_ALERT,
  signedOutThenHintForgotten,
} from "@/lib/profile-actions";
import { useClerk, useUser } from "@clerk/expo";
import * as Effect from "effect/Effect";
import * as Application from "expo-application";
import * as Updates from "expo-updates";
import { Stack, usePathname, useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";
import { devLog } from "@/lib/logger";
import { Palette } from "@/constants/Palette";

const customerCenterShown = attempting(() => import("react-native-purchases-ui")).pipe(
  Effect.flatMap(({ default: RevenueCatUI }) => attempting(() => RevenueCatUI.presentCustomerCenter())),
  Effect.catch(failureToasted("Error opening Customer Center:", "Unable to open Customer Center. Please try again later.")),
);

export default function ProfileScreen() {
  const screenInsets = useScreenHorizontalInsets();
  const colors = useAppColors();
  const { signOut } = useClerk();
  const { user } = useUser();
  const router = useRouter();
  const pathname = usePathname();
  const [isAccountOpen, setIsAccountOpen] = useState(false);
  const accountSheet = useAccountSheetCleanup();
  const [isClearingCache, setIsClearingCache] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const signOutInFlight = useRef(false);
  const insets = useSafeAreaInsets();
  const { currentMeets, selectedMeetSynced, availableMeetsRefreshed } = useSelectedMeet();

  useEffect(() => {
    devLog("[Profile] Mounted", { pathname, userId: user?.id });
    return () => {
      devLog("[Profile] Unmounted");
    };
  }, [pathname, user?.id]);

  const screenLeft = useMemo(() => Effect.sync(() => router.dismissTo("/(tabs)/(index)")), [router]);

  const handleSignOut = () => {
    if (signOutInFlight.current) return;
    signOutInFlight.current = true;
    setIsSigningOut(true);
    Effect.runFork(
      signedOutThenHintForgotten(signOut, authCacheCleared).pipe(
        Effect.andThen(screenLeft),
        bugsAsFailures,
        Effect.catch(failureToasted("Error signing out:", "Failed to sign out. Please try again.")),
        Effect.ensuring(Effect.sync(() => {
          signOutInFlight.current = false;
          setIsSigningOut(false);
        })),
      ),
    );
  };

  const closeAccount = useCallback(() => setIsAccountOpen(false), []);

  const confirmDeleteAccount = () => {
    Alert.alert(ACCOUNT_DELETION_TITLE, accountDeletionMessage(Platform.OS), [
      { text: "Cancel", style: "cancel" },
      {
        text: "Manage Subscription",
        onPress: () => {
          openWebLink(subscriptionManagementUrl(Platform.OS));
        },
      },
      {
        text: "Continue",
        style: "destructive",
        onPress: () => {
          accountSheet.opened(user?.id);
          setIsAccountOpen(true);
        },
      },
    ]);
  };
  const { signedOut: accountSheetUserCleared } = accountSheet;
  const handleSignedOutInAccount = useCallback(() => {
    Effect.runFork(
      accountSheetUserCleared.pipe(
        Effect.andThen(authCacheCleared),
        Effect.ensuring(screenLeft),
        bugsReported("Error leaving the account sheet:"),
      ),
    );
  }, [accountSheetUserCleared, screenLeft]);

  const sendEmailFeedback = () => {
    const url = feedbackMailtoUrl({
      os: Platform.OS,
      osVersion: Platform.Version,
      appVersion: Application.nativeApplicationVersion,
      buildVersion: Application.nativeBuildVersion,
      updateId: Updates.updateId,
      user,
    });

    Effect.runFork(
      attempting(() => Linking.openURL(url)).pipe(
        Effect.tapError(logged("[Profile] Could not open the feedback email", "warn")),
        Effect.catch(() => alerted(NO_MAIL_APP_ALERT.title, NO_MAIL_APP_ALERT.message)),
      ),
    );
  };

  const handleClearCache = () => {
    if (isClearingCache) return;

    setIsClearingCache(true);
    Effect.runFork(
      cachedMeetDataCleared({ currentMeets, availableMeetsRefreshed, selectedMeetSynced }).pipe(
        Effect.map((outcome) => showToast(clearCacheToast(outcome))),
        bugsAsFailures,
        Effect.catch(failureToasted("Error clearing cache:", "Failed to clear cache. Please try again.")),
        Effect.ensuring(Effect.sync(() => setIsClearingCache(false))),
      ),
    );
  };

  const confirmClearCache = () => {
    Alert.alert(
      "Clear Cache",
      "This will clear cached meet data on this device and immediately re-sync it.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear Cache",
          style: "destructive",
          onPress: handleClearCache,
        },
      ],
    );
  };

  return (
    <ThemedView
      style={[styles.container, { backgroundColor: colors.background }, screenInsets]}
    >
      <Stack.Screen
        options={{
          ...stackHeaderOptions(colors),
          headerTitle: "My Profile",
        }}
      />

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingHorizontal: 20,
            paddingTop: 20,
            paddingBottom: Math.max(80, insets.bottom + 60),
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.card, { backgroundColor: colors.card }]}>
          <ListRow
            label="Edit Profile"
            detail={user?.primaryEmailAddress?.emailAddress || "Not set"}
            isLast
            onPress={() => {
              accountSheet.opened(user?.id);
              setIsAccountOpen(true);
            }}
          />
        </View>

        <View style={[styles.card, { backgroundColor: colors.card }]}>
          <NotificationSettings />
          <AutoUnsaveSetting />
          <AnalyticsSetting />
          <ListRow
            label="Widget Settings"
            detail={
              Platform.OS === "ios"
                ? "Set filters for large Apple widgets."
                : "Set filters for home screen widgets."
            }
            isLast={Platform.OS !== "android"}
            onPress={() => router.push("/schedule-toolbar/widget-settings")}
          />
          {Platform.OS === "android" && (
            <AndroidCalendarSetting />
          )}
        </View>

        <View style={[styles.card, { backgroundColor: colors.card }]}>
          <ListRow label="Customer Support" onPress={() => Effect.runFork(customerCenterShown)} />
          <ListRow
            testID="profile-submit-meet"
            label="Submit a Meet"
            onPress={() => router.push(SUBMIT_MEET_ROUTE)}
          />
          <ListRow label="Submit Feedback" onPress={sendEmailFeedback} />
          <ListRow
            label={isClearingCache ? "Clearing Cache..." : "Clear Cache"}
            busy={isClearingCache}
            isLast
            onPress={confirmClearCache}
          />
        </View>

        <View style={styles.legalLinks}>
          <Pressable
            onPress={() => openWebLink(PRIVACY_URL)}
          >
            <ThemedText style={[styles.legalText, { color: colors.link }]}>
              Privacy Policy
            </ThemedText>
          </Pressable>
          <ThemedText
            style={[styles.legalText, { color: colors.secondaryText }]}
          >
            {" "}
            •
{" "}
          </ThemedText>
          <Pressable
            onPress={() => openWebLink(TERMS_URL)}
          >
            <ThemedText style={[styles.legalText, { color: colors.link }]}>
              Terms of Use
            </ThemedText>
          </Pressable>
          <ThemedText
            style={[styles.legalText, { color: colors.secondaryText }]}
          >
            {" "}
            •
{" "}
          </ThemedText>
          <Pressable
            onPress={() =>
              openWebLink(
                Platform.OS === "ios"
                  ? "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/"
                  : "https://meetcal.app/eula",
              )
            }
          >
            <ThemedText style={[styles.legalText, { color: colors.link }]}>
              User Agreement
            </ThemedText>
          </Pressable>
        </View>
        <Pressable
          onPress={confirmDeleteAccount}
          accessibilityRole="button"
          style={{ alignSelf: "center", marginBottom: 8 }}
        >
          <ThemedText style={[styles.legalText, { color: colors.link }]}>
            Delete Your Account
          </ThemedText>
        </Pressable>

        <TouchableOpacity
          style={[styles.signOutButton, isSigningOut && styles.disabledButton]}
          onPress={handleSignOut}
          disabled={isSigningOut}
          accessibilityRole="button"
          accessibilityState={{ disabled: isSigningOut, busy: isSigningOut }}
        >
          {isSigningOut ? (
            <ActivityIndicator color={Palette.white} />
          ) : (
            <ThemedText style={styles.signOutButtonText}>Sign Out</ThemedText>
          )}
        </TouchableOpacity>
      </ScrollView>

      <ClerkAccountModal
        visible={isAccountOpen}
        onClose={closeAccount}
        onSignedOut={handleSignedOutInAccount}
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
  },
  card: {
    borderRadius: 12,
    marginBottom: 16,
    shadowColor: Palette.shadow,
    shadowOffset: {
      width: 0,
      height: 1,
    },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 2,
    overflow: "hidden",
  },
  disabledButton: {
    opacity: 0.65,
  },
  signOutButton: {
    backgroundColor: Palette.systemRed,
    padding: 16,
    borderRadius: 12,
    alignItems: "center",
    marginTop: 14,
  },
  signOutButtonText: {
    color: Palette.white,
    fontSize: 17,
    fontWeight: "600",
  },
  legalLinks: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 8,
  },
  legalText: {
    fontSize: 14,
  },
});
