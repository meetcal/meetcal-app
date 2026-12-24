import type { ToastOptions } from "@/lib/toast";

export type PremiumAccess = "granted" | "denied" | "checking" | "unknown";

export const CALENDAR_EXPORT_IS_PREMIUM = true;

export const PREMIUM_SIGN_IN_MESSAGE = "Sign in to access premium features.";

export function resolvePremiumAccess({
  isSubscribed,
  isLoading,
}: {
  isSubscribed: boolean | null;
  isLoading: boolean;
}): PremiumAccess {
  if (isSubscribed === true) return "granted";
  if (isSubscribed === false) return "denied";
  return isLoading ? "checking" : "unknown";
}

export type PremiumAction =
  | { kind: "proceed" }
  | { kind: "paywall" }
  | { kind: "notify"; toast: ToastOptions };

const CHECKING_TOAST: ToastOptions = {
  type: "info",
  message: "Checking your subscription. Try again in a moment.",
};

const UNKNOWN_TOAST: ToastOptions = {
  type: "info",
  message: "Can't confirm your subscription right now. Connect to the internet and try again.",
};

export function premiumPendingToast(access: "checking" | "unknown"): ToastOptions {
  return access === "checking" ? CHECKING_TOAST : UNKNOWN_TOAST;
}

export function premiumActionFor(access: PremiumAccess): PremiumAction {
  switch (access) {
    case "granted":
      return { kind: "proceed" };
    case "denied":
      return { kind: "paywall" };
    case "checking":
    case "unknown":
      return { kind: "notify", toast: premiumPendingToast(access) };
  }
}
