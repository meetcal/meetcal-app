import * as Effect from "effect/Effect";

import { logged } from "@/lib/device-storage";
import { attempting, bugsAsFailures } from "@/lib/effects";

export const signedOutThenHintForgotten = <E>(signOut: () => Promise<unknown>, hintForgotten: Effect.Effect<void, E>) =>
  attempting(signOut).pipe(
    Effect.andThen(
      hintForgotten.pipe(
        bugsAsFailures,
        Effect.catch(logged("[Profile] Signed out, but the offline sign-in hint was not cleared", "warn")),
      ),
    ),
  );

export const FEEDBACK_EMAIL = "maddisen@meetcal.app";
const FEEDBACK_SUBJECT = "MeetCal App Feedback";

export interface FeedbackContext {
  os: string;
  osVersion: string | number;
  appVersion: string | null;
  buildVersion: string | null;
  updateId: string | null;
  user:
    | {
        id?: string | null;
        firstName?: string | null;
        lastName?: string | null;
      }
    | null
    | undefined;
}

export function feedbackMailtoUrl(context: FeedbackContext): string {
  const name = [context.user?.firstName, context.user?.lastName]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" ");
  const appVersion = context.appVersion
    ? context.buildVersion
      ? `${context.appVersion} (${context.buildVersion})`
      : context.appVersion
    : "Unknown";

  const body = [
    "---- Device Info ----",
    `OS: ${context.os} ${context.osVersion}`,
    `App Version: ${appVersion}`,
    `Update: ${context.updateId ?? "Embedded"}`,
    "",
    "---- User Info ----",
    `Name: ${name || "Not provided"}`,
    `User ID: ${context.user?.id ?? "Signed out"}`,
    "",
    "---- Feedback ----",
    "",
  ].join("\n");

  return `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(FEEDBACK_SUBJECT)}&body=${encodeURIComponent(body)}`;
}

export const NO_MAIL_APP_ALERT = {
  title: "Couldn't Open Mail",
  message: `No email app is set up on this device. Send your feedback to ${FEEDBACK_EMAIL}.`,
} as const;
