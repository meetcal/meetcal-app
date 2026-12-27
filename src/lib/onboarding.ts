import * as Effect from "effect/Effect";

import {
  CURRENT_VERSION,
  parseSeenVersions,
  VERSION_ANNOUNCEMENT_KEY,
} from "@/config/version-announcements";
import { logged, loggedAs, removeStored, storedText, storeJson, storeText } from "@/lib/device-storage";

const ONBOARDING_COMPLETED_KEY = "@onboarding_completed";

export const ONBOARDING_PAGE_COUNT = 9;

export const onboardingComplete = storedText(ONBOARDING_COMPLETED_KEY).pipe(
  Effect.map((completed) => completed === "true"),
  Effect.catch(loggedAs(false, "Error checking onboarding status:")),
);

export const onboardingReset = removeStored(ONBOARDING_COMPLETED_KEY).pipe(
  Effect.catch(logged("Error resetting onboarding:")),
);

const seenVersions = storedText(VERSION_ANNOUNCEMENT_KEY).pipe(Effect.map(parseSeenVersions));

export const announcementSeen = (version: string) =>
  seenVersions.pipe(Effect.map((seen) => seen.includes(version)));

export const announcementMarkedSeen = Effect.fnUntraced(function* (version: string) {
  const seen = yield* seenVersions;
  if (!seen.includes(version)) yield* storeJson(VERSION_ANNOUNCEMENT_KEY, [...seen, version]);
});

export const onboardingFinished = storeText(ONBOARDING_COMPLETED_KEY, "true").pipe(
  Effect.andThen(
    announcementMarkedSeen(CURRENT_VERSION).pipe(
      Effect.catch(logged("Error marking version announcement seen:")),
    ),
  ),
);

export function onboardingSkipAction(page: number): { kind: "page"; page: number } | { kind: "finish" } {
  return page < ONBOARDING_PAGE_COUNT
    ? { kind: "page", page: ONBOARDING_PAGE_COUNT }
    : { kind: "finish" };
}
