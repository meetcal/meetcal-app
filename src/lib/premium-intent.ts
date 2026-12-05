import type { CustomerInfo } from "react-native-purchases";
import { getSimulatedSubscriptionStatus } from "@/config/development";
import { isInternalRoutePath } from "@/utils/deepLinks";

export const SUBSCRIPTION_ENTITLEMENT_ID = "Subscriptions";

export const PREMIUM_INTENT_TTL_MS = 30_000;

const DEFAULT_PAYWALL_FROM = "/(tabs)";

const PREMIUM_FEATURES: ReadonlySet<string> = new Set([
  "qualifying-totals",
  "attempt-estimator",
  "sort-athletes",
  "session-reminders",
  "add-to-calendar",
  "auto-unsave-started-sessions",
  "athlete-bests",
  "athlete-results",
  "share-schedule-image",
  "export-csv",
]);

export interface PremiumIntent {
  feature: string;
  from: string;
}

interface PendingIntent extends PremiumIntent {
  userId: string;
  recordedAt: number;
}

interface ConfirmedIdentity {
  appUserId: string;
  isSubscribed: boolean;
}

let pending: PendingIntent | null = null;
let confirmed: ConfirmedIdentity | null = null;

export function isPremiumFeature(feature: unknown): feature is string {
  return typeof feature === "string" && PREMIUM_FEATURES.has(feature);
}

export function hasSubscriptionEntitlement(info: CustomerInfo): boolean {
  const simulated = getSimulatedSubscriptionStatus();
  if (simulated !== null) return simulated;
  return info.entitlements.active[SUBSCRIPTION_ENTITLEMENT_ID] != null;
}

function settle(now: number): PremiumIntent | null {
  if (!pending) return null;
  if (now - pending.recordedAt > PREMIUM_INTENT_TTL_MS) {
    pending = null;
    return null;
  }
  if (!confirmed || confirmed.appUserId !== pending.userId) return null;

  const { feature, from } = pending;
  pending = null;
  return confirmed.isSubscribed ? null : { feature, from };
}

export function recordPremiumIntent(
  intent: { userId: string | null | undefined; feature: unknown; from: unknown },
  now: number = Date.now(),
): PremiumIntent | null {
  if (!intent.userId || !isPremiumFeature(intent.feature)) {
    pending = null;
    return null;
  }
  pending = {
    userId: intent.userId,
    feature: intent.feature,
    from: isInternalRoutePath(intent.from) ? intent.from : DEFAULT_PAYWALL_FROM,
    recordedAt: now,
  };
  return settle(now);
}

export function confirmRevenueCatIdentity(
  appUserId: string,
  isSubscribed: boolean,
  now: number = Date.now(),
): PremiumIntent | null {
  confirmed = { appUserId, isSubscribed };
  return settle(now);
}

export function forgetRevenueCatIdentity(): void {
  confirmed = null;
}

export function resetPremiumIntentState(): void {
  pending = null;
  confirmed = null;
}

export function paywallRouteFor(intent: PremiumIntent) {
  return {
    pathname: "/shared-screens/paywall" as const,
    params: { from: intent.from, feature: intent.feature },
  };
}
