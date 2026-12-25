import { showToast } from "@/lib/toast";
import { useExactAlarmStatus } from "@/hooks/useExactAlarmStatus";
import { useRequirePremium } from "@/hooks/useRequirePremium";
import {
  type ExactAlarmStatus,
  offerExactAlarmSettingsIfDenied,
} from "@/lib/exact-alarms";
import {
  readReminderPreference,
  requestReminderPermission,
  setRemindersEnabled,
} from "@/lib/reminder-preference";
import React, { useEffect, useRef, useState } from "react";
import { Alert, Linking } from "react-native";
import { ProfileSwitchSetting } from "./ProfileSwitchSetting";
import { devLog } from "@/lib/logger";

const REMINDERS_GUARD = {
  feature: "session-reminders",
  message: "Sign in to enable session reminders.",
  returnPath: "/schedule-toolbar/profile",
};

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

function offerNotificationSettings(): void {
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
}

export function NotificationSettings() {
  const { requireAuth, requirePremium, access } = useRequirePremium();
  const [isEnabled, setIsEnabled] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isNeverWritten, setIsNeverWritten] = useState(false);
  const [autoEnableAttempted, setAutoEnableAttempted] = useState(false);
  const [isToggling, setIsToggling] = useState(false);
  const togglingRef = useRef(false);
  const exactAlarmStatus = useExactAlarmStatus();

  const isSubscribed = access === "granted";
  const isOn = isSubscribed && (isEnabled || isNeverWritten);

  useEffect(() => {
    let isCancelled = false;
    const load = async () => {
      try {
        const preference = await readReminderPreference();
        if (!isCancelled) {
          setIsEnabled(preference === true);
          setIsNeverWritten(preference === null);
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
    const newEnabledState = auto || !isOn;
    if (!auto) {
      const isAllowed = newEnabledState ? requirePremium(REMINDERS_GUARD) : requireAuth(REMINDERS_GUARD);
      if (!isAllowed) return;
    }

    const previous = { enabled: isEnabled, neverWritten: isNeverWritten };

    try {
      if (newEnabledState) {
        const permission = await requestReminderPermission();
        if (permission !== "granted") {
          if (auto) await recordDeclinedAutoEnable();
          else if (permission === "blocked") offerNotificationSettings();
          return;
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
      value={isOn}
      onToggle={() => void handleToggle()}
      showPremiumBadge={!isSubscribed}
      switchDisabled={!isSubscribed}
      isLoading={isLoading || isToggling}
    />
  );
}
