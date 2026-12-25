import AsyncStorage from "@react-native-async-storage/async-storage";
import { markAccountDeleted } from "@/lib/deleted-accounts";
import { getOutboxSeededKey, getSavedSessionsOutboxKey } from "@/lib/saved-sessions-outbox";
import { getSessionEditTimesKey } from "@/lib/session-edit-times";
import { getAllSavedSessionsKeys } from "@/utils/session";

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

export async function clearLocalUserData(userId: string): Promise<void> {
  markAccountDeleted(userId);
  await AsyncStorage.removeMany([...getAllSavedSessionsKeys(userId), getSavedSessionsOutboxKey(userId), getOutboxSeededKey(userId), getSessionEditTimesKey(userId)]);
}
