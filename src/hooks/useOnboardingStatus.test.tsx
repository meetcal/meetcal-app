import AsyncStorage from "@react-native-async-storage/async-storage";

import { useOnboardingStatus } from "@/hooks/useOnboardingStatus";
import { promised } from "@/test-support/promising";
import { onboardingFinished } from "@/lib/onboarding";
import { flushEffects } from "@/test-support/async";
import { renderHook } from "@/test-support/render";

describe("useOnboardingStatus", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it("shows the tour until it was finished", async () => {
    const first = renderHook(useOnboardingStatus);
    expect(first.current.onboardingStatus).toBe("checking");
    await flushEffects();
    expect(first.current.onboardingStatus).toBe("showing");

    await promised(onboardingFinished);
    const next = renderHook(useOnboardingStatus);
    await flushEffects();
    expect(next.current.onboardingStatus).toBe("done");
  });
});
