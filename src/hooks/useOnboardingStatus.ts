import * as Effect from "effect/Effect";
import { useCallback, useEffect, useState } from "react";

import { useLatestRun } from "@/hooks/useLatestRun";
import { isMaestroE2E } from "@/lib/e2e";
import { onboardingComplete } from "@/lib/onboarding";

export type OnboardingStatus = "checking" | "showing" | "done";

export function useOnboardingStatus(): {
  onboardingStatus: OnboardingStatus;
  completeOnboarding: () => void;
} {
  const [onboardingStatus, setOnboardingStatus] = useState<OnboardingStatus>("checking");
  const { run, stop } = useLatestRun();

  useEffect(() => {
    if (isMaestroE2E()) {
      setOnboardingStatus("done");
      return;
    }
    void run(onboardingComplete.pipe(Effect.map((isComplete) => setOnboardingStatus(isComplete ? "done" : "showing"))));
    return stop;
  }, [run, stop]);

  const completeOnboarding = useCallback(() => setOnboardingStatus("done"), []);
  return { onboardingStatus, completeOnboarding };
}
