import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import { OneSignal } from "react-native-onesignal";

import { PUSH_PERMISSION_PROMPT_DELAY_MS, pushPermissionAskedAfterFirstPaint } from "@/lib/push-permission";
import { promised } from "@/test-support/promising";
import { deviceAgeKnown, deviceAgeSettled } from "@/lib/known-age";
import { forgetKnownAge } from "@/test-support/known-age";
import { onboardingFinished } from "@/lib/onboarding";

jest.mock("react-native-onesignal", () => ({
  OneSignal: { Notifications: { requestPermission: jest.fn(async () => true) } },
}));

const requestPermission = jest.mocked(OneSignal.Notifications.requestPermission);

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  forgetKnownAge();
  deviceAgeSettled();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("pushPermissionAskedAfterFirstPaint", () => {
  it("asks once the delay is over, and not before", async () => {
    await promised(onboardingFinished);
    const asked = promised(pushPermissionAskedAfterFirstPaint);

    await jest.advanceTimersByTimeAsync(PUSH_PERMISSION_PROMPT_DELAY_MS - 1);
    expect(requestPermission).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await asked;

    expect(requestPermission.mock.calls).toEqual([[false]]);
  });

  it("does not ask on the launch where the tour was still to come, even if it ends within the delay", async () => {
    const asked = promised(pushPermissionAskedAfterFirstPaint);
    await jest.advanceTimersByTimeAsync(1);
    await promised(onboardingFinished);
    await jest.advanceTimersByTimeAsync(PUSH_PERMISSION_PROMPT_DELAY_MS);
    await asked;
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("waits for the store's answer about age", async () => {
    await jest.isolateModulesAsync(async () => {
      const age = jest.requireActual<typeof import("@/lib/known-age")>("@/lib/known-age");
      const launch = jest.requireActual<typeof import("@/lib/push-permission")>("@/lib/push-permission");
      const onboarding = jest.requireActual<typeof import("@/lib/onboarding")>("@/lib/onboarding");
      const oneSignal = jest.requireMock<typeof import("react-native-onesignal")>("react-native-onesignal").OneSignal;
      await promised(onboarding.onboardingFinished);
      const asked = promised(launch.pushPermissionAskedAfterFirstPaint);
      await jest.advanceTimersByTimeAsync(2 * PUSH_PERMISSION_PROMPT_DELAY_MS);
      expect(oneSignal.Notifications.requestPermission).not.toHaveBeenCalled();
      age.deviceAgeSettled();
      await asked;
      expect(oneSignal.Notifications.requestPermission).toHaveBeenCalledTimes(1);
    });
  });

  it("never asks a child under 13", async () => {
    deviceAgeKnown("under13");
    await promised(onboardingFinished);
    const asked = promised(pushPermissionAskedAfterFirstPaint);
    await jest.advanceTimersByTimeAsync(PUSH_PERMISSION_PROMPT_DELAY_MS);
    await asked;
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("asks a teenager as it asks an adult", async () => {
    deviceAgeKnown("13to17");
    await promised(onboardingFinished);
    const asked = promised(pushPermissionAskedAfterFirstPaint);
    await jest.advanceTimersByTimeAsync(PUSH_PERMISSION_PROMPT_DELAY_MS);
    await asked;
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it("does not ask when it is stopped first", async () => {
    await promised(onboardingFinished);
    const fiber = Effect.runFork(pushPermissionAskedAfterFirstPaint);
    await jest.advanceTimersByTimeAsync(PUSH_PERMISSION_PROMPT_DELAY_MS - 1);
    fiber.interruptUnsafe();
    await jest.advanceTimersByTimeAsync(PUSH_PERMISSION_PROMPT_DELAY_MS);
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("logs a refusal by the phone", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const refused = new Error("refused");
    requestPermission.mockRejectedValueOnce(refused);
    await promised(onboardingFinished);
    const asked = promised(pushPermissionAskedAfterFirstPaint);
    await jest.advanceTimersByTimeAsync(PUSH_PERMISSION_PROMPT_DELAY_MS);
    await asked;
    expect(warn).toHaveBeenCalledWith("OneSignal permission request failed:", refused);
    warn.mockRestore();
  });
});
