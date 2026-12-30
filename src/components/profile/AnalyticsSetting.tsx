import * as Effect from "effect/Effect";
import React, { useEffect, useState } from "react";

import { ProfileSwitchSetting } from "@/components/profile/ProfileSwitchSetting";
import { useIsMinor } from "@/hooks/useKnownAge";
import { logged } from "@/lib/device-storage";
import { bugsAsFailures } from "@/lib/effects";
import { failureToasted } from "@/lib/failure-toast";
import { analyticsShared, analyticsSharingChanged } from "@/lib/posthog";

export function AnalyticsSetting() {
  const isMinor = useIsMinor();
  const [isShared, setIsShared] = useState<boolean | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    const loading = Effect.runFork(
      analyticsShared.pipe(
        Effect.map(setIsShared),
        bugsAsFailures,
        Effect.catch(logged("Failed to read the analytics choice:", "warn")),
      ),
    );
    return () => loading.interruptUnsafe();
  }, []);

  const handleToggle = () => {
    if (isShared === null || isSaving) return;
    setIsSaving(true);
    Effect.runFork(
      analyticsSharingChanged(!isShared).pipe(
        Effect.map(setIsShared),
        bugsAsFailures,
        Effect.catch(failureToasted("Error changing the analytics choice:", "Couldn't save your analytics choice. Please try again.")),
        Effect.ensuring(Effect.sync(() => setIsSaving(false))),
      ),
    );
  };

  if (isMinor) return null;

  return (
    <ProfileSwitchSetting
      label="Share Usage Analytics"
      value={isShared === true}
      onToggle={handleToggle}
      isLoading={isShared === null || isSaving}
    />
  );
}
