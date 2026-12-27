import { useRequirePremium } from "@/hooks/useRequirePremium";
import { autoUnsaveChanged, userPreferences } from "@/lib/api/user-preferences-api";
import { promised } from "@/lib/effects";
import { showToast } from "@/lib/toast";
import { useAuth, useUser } from "@clerk/expo";
import React, { useEffect, useRef, useState } from "react";
import { ProfileSwitchSetting } from "./ProfileSwitchSetting";

const AUTO_UNSAVE_GUARD = {
  feature: "auto-unsave-started-sessions",
  message: "Sign in to manage saved session cleanup.",
  returnPath: "/schedule-toolbar/profile",
};

export function AutoUnsaveSetting() {
  const { requireAuth, requirePremium, access } = useRequirePremium();
  const isSubscribed = access === "granted";
  const { user } = useUser();
  const { getToken } = useAuth();
  const [isEnabled, setIsEnabled] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    if (!user?.id) {
      setIsEnabled(false);
      setLoadFailed(false);
      setIsLoading(false);
      return;
    }

    let cancelled = false;

    const loadPreference = async () => {
      try {
        const token = await getToken();
        if (!token) throw new Error("Missing Clerk token");
        const result = await promised(userPreferences(token));
        if (!cancelled) {
          setIsEnabled(result.auto_unsave_started_sessions);
          setLoadFailed(false);
        }
      } catch (error) {
        if (!cancelled) {
          console.warn("Failed to load auto-unsave preference:", error);
          setLoadFailed(true);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    void loadPreference();
    return () => {
      cancelled = true;
    };
  }, [getToken, user?.id]);

  const handleToggle = async () => {
    if (savingRef.current) return;
    if (!requireAuth(AUTO_UNSAVE_GUARD)) return;

    if (loadFailed) {
      showToast({
        type: "error",
        message: "Couldn't read your current setting. Try again once you're back online.",
      });
      return;
    }

    const nextValue = !isEnabled;
    if (nextValue && !requirePremium(AUTO_UNSAVE_GUARD)) return;

    savingRef.current = true;
    setIsSaving(true);
    setIsEnabled(nextValue);
    try {
      const token = await getToken();
      if (!token) throw new Error("Missing Clerk token");
      const result = await promised(autoUnsaveChanged(token, nextValue));
      setIsEnabled(result.auto_unsave_started_sessions);
    } catch (error) {
      setIsEnabled(!nextValue);
      console.error("Error updating auto-unsave setting:", error);
      showToast({
        type: "error",
        message: "Failed to update auto-remove setting. Please try again.",
      });
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  const isPaused = isEnabled && access === "denied" && !loadFailed;

  return (
    <ProfileSwitchSetting
      label="Auto-Remove Saved Sessions"
      description={
        loadFailed
          ? "Couldn't load this setting. Check your connection and reopen this screen."
          : isPaused
            ? "Paused while you're not subscribed. Turn it off, or subscribe to keep removing sessions 2 hours after they start."
            : "Remove sessions 2 hours after they start."
      }
      value={isEnabled && !loadFailed}
      onToggle={handleToggle}
      showPremiumBadge={!isSubscribed}
      switchDisabled={loadFailed || (!isSubscribed && !isEnabled)}
      isLoading={isLoading || isSaving}
    />
  );
}
