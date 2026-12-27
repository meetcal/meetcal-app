import { showToast } from "@/lib/toast";
import { useExactAlarmStatus } from "@/hooks/useExactAlarmStatus";
import { useLatestRun } from "@/hooks/useLatestRun";
import { useRequirePremium } from "@/hooks/useRequirePremium";
import { loggedAs } from "@/lib/device-storage";
import { bugsAsFailures, thrownError } from "@/lib/effects";
import {
  type ExactAlarmStatus,
  exactAlarmSettingsOffered,
} from "@/lib/exact-alarms";
import {
  reminderPermission,
  reminderPreference,
  remindersSet,
} from "@/lib/reminder-preference";
import * as Effect from "effect/Effect";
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

  const { run, stop } = useLatestRun();

  useEffect(() => {
    void run(
      reminderPreference.pipe(
        Effect.catch(loggedAs("unread" as const, "Error loading notification settings:")),
        Effect.map((preference) => {
          setIsEnabled(preference === true);
          if (preference !== "unread") setIsNeverWritten(preference === null);
          setIsLoading(false);
        }),
      ),
    );
    return stop;
  }, [run, stop]);

  useEffect(() => {
    if (isSubscribed && isNeverWritten && !isLoading && !autoEnableAttempted) {
      devLog(
        "Subscription active and reminders off, attempting to enable automatically.",
      );
      setAutoEnableAttempted(true);
      handleToggle({ auto: true });
    }
    // oxlint-disable-next-line react/exhaustive-deps -- turns reminders on once for a subscriber who has never chosen
  }, [isSubscribed, isNeverWritten, isLoading, autoEnableAttempted]);

  const toggled = Effect.fnUntraced(function* (newEnabledState: boolean, auto: boolean) {
    if (newEnabledState) {
      const permission = yield* reminderPermission;
      if (permission !== "granted") {
        if (auto) {
          setIsEnabled(false);
          setIsNeverWritten(false);
          yield* remindersSet(false);
        } else if (permission === "blocked") offerNotificationSettings();
        return;
      }
    }

    setIsEnabled(newEnabledState);
    setIsNeverWritten(false);

    yield* remindersSet(newEnabledState);
    if (newEnabledState && !auto) yield* exactAlarmSettingsOffered;
  });

  const handleToggle = ({ auto = false }: { auto?: boolean } = {}) => {
    if (togglingRef.current) return;
    const newEnabledState = auto || !isOn;
    if (!auto) {
      const isAllowed = newEnabledState ? requirePremium(REMINDERS_GUARD) : requireAuth(REMINDERS_GUARD);
      if (!isAllowed) return;
    }

    togglingRef.current = true;
    setIsToggling(true);
    const restored = (failure: unknown) =>
      Effect.sync(() => {
        console.error("Error toggling notifications:", thrownError(failure));
        if (!auto) {
          showToast({
            type: "error",
            message: "Failed to update notification settings. Please try again.",
          });
        }
        setIsEnabled(isEnabled);
        setIsNeverWritten(isNeverWritten);
      });
    const settled = Effect.sync(() => {
      togglingRef.current = false;
      setIsToggling(false);
    });
    Effect.runFork(toggled(newEnabledState, auto).pipe(bugsAsFailures, Effect.catch(restored), Effect.ensuring(settled)));
  };

  if (isLoading) {
    return null;
  }

  return (
    <ProfileSwitchSetting
      label="Session Reminders"
      description={remindersDescription(exactAlarmStatus)}
      value={isOn}
      onToggle={() => handleToggle()}
      showPremiumBadge={!isSubscribed}
      switchDisabled={!isSubscribed}
      isLoading={isLoading || isToggling}
    />
  );
}
