import type { ToastOptions } from "@/lib/toast";

export type PaywallEvent = "purchase" | "restore" | "dismiss";

export type PaywallExit = "return" | "stay" | "nothing-restored";

export function paywallExitFor({
  event,
  inline,
  hasEntitlement,
}: {
  event: PaywallEvent;
  inline: boolean;
  hasEntitlement: boolean;
}): PaywallExit {
  if (event === "dismiss") return "return";
  if (event === "restore" && !hasEntitlement) return "nothing-restored";
  return inline ? "stay" : "return";
}

export const NOTHING_RESTORED_TOAST: ToastOptions = {
  type: "info",
  message: "No active subscription was found to restore for this account.",
};

export type PaywallLoadError = "offline" | "failed" | "empty";

export function paywallErrorCopy(error: PaywallLoadError): { title: string; message: string } {
  switch (error) {
    case "offline":
      return {
        title: "You're offline",
        message: "Connect to the internet to see subscription plans.",
      };
    case "empty":
      return {
        title: "No plans available",
        message: "Subscription plans aren't available right now. Please try again later.",
      };
    case "failed":
      return {
        title: "Couldn't load plans",
        message: "Something went wrong loading subscription plans.",
      };
  }
}
