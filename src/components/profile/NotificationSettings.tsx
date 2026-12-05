import { SubscriptionStatus } from "@/app/schedule-toolbar/profile";
import { showToast } from "@/components/ui/Toast";
import { premiumPendingToast } from "@/lib/premium-access";
import { AuthGuardOptions } from "@/utils/authGuard";
import { useExactAlarmStatus } from "@/hooks/useExactAlarmStatus";
import {
  type ExactAlarmStatus,
  offerExactAlarmSettingsIfDenied,
} from "@/lib/exact-alarms";
import { setRemindersEnabled } from "@/lib/reminder-preference";
import {
  ensureReminderChannel,
  NOTIFICATION_ENABLED_KEY,
  NOTIFICATION_PROMPT_SHOWN_KEY,
} from "@/utils/notifications";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Notifications from "expo-notifications";
import type { useRouter } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { Alert, Linking } from "react-native";
import { ProfileSwitchSetting } from "./ProfileSwitchSetting";
import { devLog } from "@/lib/logger";

const REMINDERS_DESCRIPTION = "Get notified 1 hour before your sessions";

function remindersDescription(status: ExactAlarmStatus | null): string {
  if (status === "denied") {
    return `${REMINDERS_DESCRIPTION}. Alarms & reminders is off for MeetCal in Android settings, so they may arrive late.`;
  }
  if (status === "unknown") {
    return `${REMINDERS_DESCRIPTION}. If Alarms & reminders is off for MeetCal in Android settings, they may arrive late.`;
  }
  return REMINDERS_DESCRIPTION;
}

function isSubscribedStatus(status: SubscriptionStatus): boolean {
  return status === "quarterly" || status === "lifetime";
}

interface NotificationSettingsProps {
  subscriptionStatus: SubscriptionStatus;
  requireAuth: (options: AuthGuardOptions) => boolean | null;
  router: ReturnType<typeof useRouter>;
}

export function NotificationSettings({
  subscriptionStatus,
  requireAuth,
  router,
}: NotificationSettingsProps) {
  const [isEnabled, setIsEnabled] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isNeverWritten, setIsNeverWritten] = useState(false);
  const [autoEnableAttempted, setAutoEnableAttempted] = useState(false);
  const [isToggling, setIsToggling] = useState(false);
  const togglingRef = useRef(false);
  const exactAlarmStatus = useExactAlarmStatus();

  const isSubscribed = isSubscribedStatus(subscriptionStatus);
  const effectiveEnabled = isEnabled || isNeverWritten;

  useEffect(() => {
    let isCancelled = false;
    const load = async () => {
      try {
        const enabled = await AsyncStorage.getItem(NOTIFICATION_ENABLED_KEY);
        if (!isCancelled) {
          setIsEnabled(enabled === "true");
          setIsNeverWritten(enabled === null);
        }
      } catch (error) {
        console.error("Error loading notification settings:", error);
        if (!isCancelled) setIsEnabled(false);
      } finally {
        if (!isCancelled) setIsLoading(false);
      }
    };
    void load();
    return () => {
      isCancelled = true;
    };
  }, []);

  useEffect(() => {
    if (isSubscribed && isNeverWritten && !isLoading && !autoEnableAttempted) {
      devLog(
        "Subscription active and reminders off, attempting to enable automatically.",
      );
      setAutoEnableAttempted(true);
      void handleToggle({ auto: true });
    }
    // oxlint-disable-next-line react/exhaustive-deps -- turns reminders on once for a subscriber who has never chosen
  }, [isSubscribed, isNeverWritten, isLoading, autoEnableAttempted]);

  const requestPermissions = async () => {
    await ensureReminderChannel();

    const { status: existingStatus } =
      await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;

    if (existingStatus !== "granted") {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }

    return finalStatus === "granted";
  };

  const recordDeclinedAutoEnable = async () => {
    setIsEnabled(false);
    setIsNeverWritten(false);
    await setRemindersEnabled(false);
  };

  const handleToggle = async (options: { auto?: boolean } = {}) => {
    if (togglingRef.current) return;
    togglingRef.current = true;
    setIsToggling(true);
    try {
      await toggle(options);
    } finally {
      togglingRef.current = false;
      setIsToggling(false);
    }
  };

  const toggle = async ({ auto = false }: { auto?: boolean } = {}) => {
    if (!auto) {
      const authResult = requireAuth({
        feature: "session-reminders",
        message: "Sign in to enable session reminders.",
        returnPath: "/schedule-toolbar/profile",
      });
      if (authResult === null || authResult === false) {
        return;
      }
    }

    if (subscriptionStatus === "unknown") {
      showToast(premiumPendingToast("unknown"));
      return;
    }
    if (!isSubscribed) {
      Alert.alert(
        "Premium Feature",
        "Session reminders are available for subscribed users. Please upgrade your plan to enable this feature.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "View Plans",
            onPress: () => {
              router.push({
                pathname: "/shared-screens/paywall",
                params: {
                  from: "/schedule-toolbar/profile",
                  feature: "session-reminders",
                },
              });
            },
          },
        ],
      );
      return;
    }

    const newEnabledState = auto ? true : !effectiveEnabled;
    const previous = { enabled: isEnabled, neverWritten: isNeverWritten };

    try {
      if (newEnabledState) {
        const hasCheckedNotifications = await AsyncStorage.getItem(
          NOTIFICATION_PROMPT_SHOWN_KEY,
        );

        if (!hasCheckedNotifications) {
          const permissionGranted = await requestPermissions();
          await AsyncStorage.setItem(NOTIFICATION_PROMPT_SHOWN_KEY, "true");
          if (!permissionGranted) {
            if (auto) await recordDeclinedAutoEnable();
            return;
          }
        } else {
          const { status: existingStatus } =
            await Notifications.getPermissionsAsync();
          if (existingStatus !== "granted") {
            if (auto) {
              await recordDeclinedAutoEnable();
              return;
            }
            Alert.alert(
              "Permission Required",
              "Please enable notifications in your device settings to receive session reminders.",
              [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Open Settings",
                  onPress: () => Linking.openSettings(),
                },
              ],
            );
            return;
          }
        }
      }

      setIsEnabled(newEnabledState);
      setIsNeverWritten(false);

      await setRemindersEnabled(newEnabledState);
      if (newEnabledState && !auto) await offerExactAlarmSettingsIfDenied();
    } catch (error) {
      console.error("Error toggling notifications:", error);
      if (!auto) {
        showToast({
          type: "error",
          message: "Failed to update notification settings. Please try again.",
        });
      }
      setIsEnabled(previous.enabled);
      setIsNeverWritten(previous.neverWritten);
    }
  };

  if (isLoading) {
    return null;
  }

  return (
    <ProfileSwitchSetting
      label="Session Reminders"
      description={remindersDescription(exactAlarmStatus)}
      value={effectiveEnabled && isSubscribed}
      onToggle={() => void handleToggle()}
      showPremiumBadge={!isSubscribed}
      switchDisabled={!isSubscribed}
      isLoading={isLoading || isToggling}
    />
  );
}
