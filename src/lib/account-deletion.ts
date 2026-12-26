import AsyncStorage from "@react-native-async-storage/async-storage";
import { markAccountDeleted } from "@/lib/deleted-accounts";
import { getOutboxSeededKey } from "@/lib/saved-sessions-outbox";
import { forgetInstall } from "@/lib/saved-sessions-install";
import { damagedKeyOf, getSessionEditTimesKey, getSavedSessionsOutboxKey, getSessionCommitKey, withSessionStorage } from "@/lib/saved-sessions-storage";
import { getSavedSessionsKey } from "@/utils/session";

export const ACCOUNT_DELETION_TITLE = "Delete Your Account";

export function accountDeletionMessage(os: string): string {
  const store = os === "ios" ? "the App Store" : "Google Play";
  return [
    "Deleting your account can't be undone. You will lose the saved sessions, notes and reminder settings tied to it.",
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

export async function clearLocalUserData(userId: string): Promise<void> {
  markAccountDeleted(userId);
  await withSessionStorage(userId, () => AsyncStorage.removeMany([
    getSessionCommitKey(userId),
    damagedKeyOf(getSessionCommitKey(userId)),
    damagedKeyOf(getSavedSessionsOutboxKey(userId)),
    getSavedSessionsKey(userId),
    ...namesTheAppListedButNeverStored(userId),
    getSavedSessionsOutboxKey(userId),
    getOutboxSeededKey(userId),
    getSessionEditTimesKey(userId),
  ]));
  await forgetInstall(userId);
}
