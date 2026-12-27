import { useRequirePremium } from "@/hooks/useRequirePremium";
import { autoUnsaveChanged, userPreferences } from "@/lib/api/user-preferences-api";
import { logged } from "@/lib/device-storage";
import { attempting, bugsAsFailures } from "@/lib/effects";
import { failureToasted } from "@/lib/failure-toast";
import { showToast } from "@/lib/toast";
import { useAuth, useUser } from "@clerk/expo";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import React, { useEffect, useRef, useState } from "react";
import { ProfileSwitchSetting } from "./ProfileSwitchSetting";

const AUTO_UNSAVE_GUARD = {
  feature: "auto-unsave-started-sessions",
  message: "Sign in to manage saved session cleanup.",
  returnPath: "/schedule-toolbar/profile",
};

class ClerkTokenMissing extends Data.TaggedError("ClerkTokenMissing")<{ message: string }> {}

const clerkToken = (getToken: () => Promise<string | null>) =>
  attempting(getToken).pipe(
    Effect.flatMap((token) => token ? Effect.succeed(token) : Effect.fail(new ClerkTokenMissing({ message: "Missing Clerk token" }))),
  );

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

    const loading = Effect.runFork(
      clerkToken(getToken).pipe(
        Effect.flatMap(userPreferences),
        Effect.map((result) => {
          setIsEnabled(result.auto_unsave_started_sessions);
          setLoadFailed(false);
        }),
        bugsAsFailures,
        Effect.tapError(logged("Failed to load auto-unsave preference:", "warn")),
        Effect.catch(() => Effect.sync(() => setLoadFailed(true))),
        Effect.andThen(Effect.sync(() => setIsLoading(false))),
      ),
    );
    return () => loading.interruptUnsafe();
  }, [getToken, user?.id]);

  const handleToggle = () => {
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
    Effect.runFork(
      clerkToken(getToken).pipe(
        Effect.flatMap((token) => autoUnsaveChanged(token, nextValue)),
        Effect.map((result) => setIsEnabled(result.auto_unsave_started_sessions)),
        bugsAsFailures,
        Effect.tapError(() => Effect.sync(() => setIsEnabled(!nextValue))),
        Effect.catch(failureToasted("Error updating auto-unsave setting:", "Failed to update auto-remove setting. Please try again.")),
        Effect.ensuring(Effect.sync(() => {
          savingRef.current = false;
          setIsSaving(false);
        })),
      ),
    );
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
