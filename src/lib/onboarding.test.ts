import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  CURRENT_VERSION,
  VERSION_ANNOUNCEMENT_KEY,
} from "@/config/version-announcements";
import {
  announcementMarkedSeen,
  announcementSeen,
  ONBOARDING_PAGE_COUNT,
  onboardingComplete,
  onboardingFinished,
  onboardingReset,
  onboardingSkipAction,
} from "@/lib/onboarding";
import { promising } from "@/test-support/promising";
import { failNextWriteOf } from "@/test-support/stored";

const checkOnboardingComplete = promising(() => onboardingComplete);
const completeOnboarding = promising(() => onboardingFinished);
const markVersionAnnouncementSeen = promising(announcementMarkedSeen);
const resetOnboarding = promising(() => onboardingReset);

describe("onboarding", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it("marks the current What's New as seen when onboarding completes", async () => {
    await AsyncStorage.setItem(VERSION_ANNOUNCEMENT_KEY, JSON.stringify(["6.0.0"]));
    expect(await checkOnboardingComplete()).toBe(false);

    await completeOnboarding();

    expect(await checkOnboardingComplete()).toBe(true);
    expect(JSON.parse((await AsyncStorage.getItem(VERSION_ANNOUNCEMENT_KEY)) ?? "null")).toEqual([
      "6.0.0",
      CURRENT_VERSION,
    ]);
  });

  it("overwrites an unreadable seen-list and does not duplicate a seen version", async () => {
    await AsyncStorage.setItem(VERSION_ANNOUNCEMENT_KEY, "{not json");
    await markVersionAnnouncementSeen("9.9.9");
    await markVersionAnnouncementSeen("9.9.9");
    expect(await AsyncStorage.getItem(VERSION_ANNOUNCEMENT_KEY)).toBe(JSON.stringify(["9.9.9"]));
  });

  it("knows which versions' news was seen", async () => {
    await markVersionAnnouncementSeen("9.9.9");
    await expect(promising(announcementSeen)("9.9.9")).resolves.toBe(true);
    await expect(promising(announcementSeen)("10.0.0")).resolves.toBe(false);
  });

  it("completes even when the What's New list cannot be stored", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    failNextWriteOf(VERSION_ANNOUNCEMENT_KEY);

    await completeOnboarding();

    expect(await checkOnboardingComplete()).toBe(true);
    expect(error).toHaveBeenCalledWith("Error marking version announcement seen:", expect.any(Error));
    error.mockRestore();
  });

  it("shows the tour when the answer cannot be read", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const damaged = new Error("damaged");
    await completeOnboarding();
    jest.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(damaged);

    await expect(checkOnboardingComplete()).resolves.toBe(false);

    expect(error).toHaveBeenCalledWith("Error checking onboarding status:", damaged);
    error.mockRestore();
  });

  it("can be reset", async () => {
    await completeOnboarding();
    await resetOnboarding();
    expect(await checkOnboardingComplete()).toBe(false);
  });

  it("skips the tour to the permissions page, and backs out from there", () => {
    expect(onboardingSkipAction(1)).toEqual({ kind: "page", page: ONBOARDING_PAGE_COUNT });
    expect(onboardingSkipAction(ONBOARDING_PAGE_COUNT - 1)).toEqual({
      kind: "page",
      page: ONBOARDING_PAGE_COUNT,
    });
    expect(onboardingSkipAction(ONBOARDING_PAGE_COUNT)).toEqual({ kind: "finish" });
  });
});
