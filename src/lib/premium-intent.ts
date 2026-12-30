import type { CustomerInfo } from "react-native-purchases";
import { isSubscribedPlan, planFromCustomerInfo } from "@/lib/subscription-status";
import { isInternalRoutePath } from "@/utils/deepLinks";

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

interface PolicyAgreement {
  userId: string;
  isDue: boolean;
}

let pending: PendingIntent | null = null;
let confirmed: ConfirmedIdentity | null = null;
let agreement: PolicyAgreement | null = null;

export function isPremiumFeature(feature: unknown): feature is string {
  return typeof feature === "string" && PREMIUM_FEATURES.has(feature);
}

export function hasSubscriptionEntitlement(info: CustomerInfo): boolean {
  return isSubscribedPlan(planFromCustomerInfo(info));
}

function settle(now: number): PremiumIntent | null {
  if (!pending) return null;
  const isAgreementKnown = agreement?.userId === pending.userId;
  if (isAgreementKnown && agreement?.isDue) return null;
  if (now - pending.recordedAt > PREMIUM_INTENT_TTL_MS) {
    pending = null;
    return null;
  }
  if (!isAgreementKnown || !confirmed || confirmed.appUserId !== pending.userId) return null;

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

export function policyAgreementKnown(userId: string, isDue: boolean, now: number = Date.now()): PremiumIntent | null {
  const wasDue = agreement?.userId === userId && agreement.isDue;
  agreement = { userId, isDue };
  if (wasDue && !isDue && pending?.userId === userId) pending.recordedAt = now;
  return settle(now);
}

export function forgetRevenueCatIdentity(): void {
  confirmed = null;
}

export function resetPremiumIntentState(): void {
  pending = null;
  confirmed = null;
  agreement = null;
}

export const PAYWALL_PATH = "/shared-screens/paywall";

export function paywallRouteFor(intent: PremiumIntent) {
  return {
    pathname: PAYWALL_PATH,
    params: { from: intent.from, feature: intent.feature },
  } as const;
}
