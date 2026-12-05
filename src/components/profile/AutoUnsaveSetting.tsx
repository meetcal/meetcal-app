import { showToast } from "@/components/ui/Toast";
import { fetchUserPreferences, patchAutoUnsavePreference } from "@/lib/api/user-preferences-api";
import { premiumActionFor, type PremiumAccess } from "@/lib/premium-access";
import { AuthGuardOptions } from "@/utils/authGuard";
import { useAuth, useUser } from "@clerk/expo";
import type { useRouter } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { ProfileSwitchSetting } from "./ProfileSwitchSetting";

interface AutoUnsaveSettingProps {
  premiumAccess: PremiumAccess;
  requireAuth: (options: AuthGuardOptions) => boolean | null;
  router: ReturnType<typeof useRouter>;
}

export function AutoUnsaveSetting({
  premiumAccess,
  requireAuth,
  router,
}: AutoUnsaveSettingProps) {
  const isSubscribed = premiumAccess === "granted";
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
        const result = await fetchUserPreferences(token);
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
    const authResult = requireAuth({
      feature: "auto-unsave-started-sessions",
      message: "Sign in to manage saved session cleanup.",
      returnPath: "/schedule-toolbar/profile",
    });
    if (authResult === null || authResult === false) {
      return;
    }

    if (loadFailed) {
      showToast({
        type: "error",
        message: "Couldn't read your current setting. Try again once you're back online.",
      });
      return;
    }

    const nextValue = !isEnabled;
    if (nextValue) {
      const premium = premiumActionFor(premiumAccess);
      if (premium.kind === "notify") {
        showToast(premium.toast);
        return;
      }
      if (premium.kind === "paywall") {
        router.push({
          pathname: "/shared-screens/paywall",
          params: {
            from: "/schedule-toolbar/profile",
            feature: "auto-unsave-started-sessions",
          },
        });
        return;
      }
    }

    savingRef.current = true;
    setIsSaving(true);
    setIsEnabled(nextValue);
    try {
      const token = await getToken();
      if (!token) throw new Error("Missing Clerk token");
      const result = await patchAutoUnsavePreference(token, nextValue);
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

  const isPaused = isEnabled && premiumAccess === "denied" && !loadFailed;

  return (
    <ProfileSwitchSetting
      label="Auto-remove Saved Sessions"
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
