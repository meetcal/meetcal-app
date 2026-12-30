import * as Effect from "effect/Effect";

import { accountAgeCleared } from "@/lib/account-age";
import { ACCOUNT_EMAIL_KEY } from "@/lib/account-email-key";
import { markAccountDeleted } from "@/lib/deleted-accounts";
import { removeStored } from "@/lib/device-storage";
import { agreementsForgotten } from "@/lib/policy-acceptance";
import { getOutboxSeededKey, getSavedSessionsOutboxKey } from "@/lib/saved-sessions-outbox";
import { getSessionEditTimesKey } from "@/lib/session-edit-times";
import { getSavedSessionsKey } from "@/utils/session";

const SHARED_SIGN_IN_WARNING =
  "MeetCal and Atlas share one sign-in. Deleting this account also removes your sign-in to Atlas. If you use Atlas, delete your account in Atlas before continuing.";

export const ACCOUNT_DELETION_TITLE = "Delete Your Account";

export function accountDeletionMessage(os: string): string {
  const store = os === "ios" ? "the App Store" : "Google Play";
  return [
    "Deleting your account can't be undone. You will lose the saved sessions, notes and reminder settings tied to it.",
    SHARED_SIGN_IN_WARNING,
    `Deleting your account does not cancel your subscription. Cancel it in ${store} first, or it will keep renewing.`,
    'Continue to your account settings and choose "Delete account" at the bottom.',
  ].join("\n\n");
}

export function subscriptionManagementUrl(os: string): string {
  return os === "ios"
    ? "https://apps.apple.com/account/subscriptions"
    : "https://play.google.com/store/account/subscriptions";
}

function namesTheAppListedButNeverStored(userId: string): string[] {
  return [`savedSessions_${userId}`, `@savedSessions_${userId}`, `sessions_${userId}`];
}

export const localUserDataCleared = (userId: string) =>
  Effect.gen(function* () {
    markAccountDeleted(userId);
    const sessions = yield* Effect.exit(
      removeStored(
        getSavedSessionsKey(userId),
        ...namesTheAppListedButNeverStored(userId),
        getSavedSessionsOutboxKey(userId),
        getOutboxSeededKey(userId),
        getSessionEditTimesKey(userId),
        ACCOUNT_EMAIL_KEY,
      ),
    );
    const age = yield* Effect.exit(accountAgeCleared(userId));
    yield* agreementsForgotten(userId);
    yield* sessions;
    yield* age;
  });
