import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  CURRENT_VERSION,
  parseSeenVersions,
  VERSION_ANNOUNCEMENT_KEY,
} from "@/config/version-announcements";

const ONBOARDING_COMPLETED_KEY = "@onboarding_completed";

export const ONBOARDING_PAGE_COUNT = 9;

export async function checkOnboardingComplete(): Promise<boolean> {
  try {
    const completed = await AsyncStorage.getItem(ONBOARDING_COMPLETED_KEY);
    return completed === "true";
  } catch (error) {
    console.error("Error checking onboarding status:", error);
    return false;
  }
}

export async function resetOnboarding(): Promise<void> {
  try {
    await AsyncStorage.removeItem(ONBOARDING_COMPLETED_KEY);
  } catch (error) {
    console.error("Error resetting onboarding:", error);
  }
}

export async function markVersionAnnouncementSeen(
  version: string = CURRENT_VERSION,
): Promise<void> {
  const stored = await AsyncStorage.getItem(VERSION_ANNOUNCEMENT_KEY);
  const seenVersions = parseSeenVersions(stored);
  if (!seenVersions.includes(version)) {
    await AsyncStorage.setItem(
      VERSION_ANNOUNCEMENT_KEY,
      JSON.stringify([...seenVersions, version]),
    );
  }
}

export async function completeOnboarding(): Promise<void> {
  await AsyncStorage.setItem(ONBOARDING_COMPLETED_KEY, "true");
  try {
    await markVersionAnnouncementSeen();
  } catch (error) {
    console.error("Error marking version announcement seen:", error);
  }
}

export function onboardingSkipAction(page: number): { kind: "page"; page: number } | { kind: "finish" } {
  return page < ONBOARDING_PAGE_COUNT
    ? { kind: "page", page: ONBOARDING_PAGE_COUNT }
    : { kind: "finish" };
}
