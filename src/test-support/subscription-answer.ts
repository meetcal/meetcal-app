import type { PremiumAccess } from "@/lib/premium-access";

export type SubscriptionAnswer = { isSubscribed: boolean | null; isLoading: boolean };

const ANSWERS: Record<PremiumAccess, SubscriptionAnswer> = {
  granted: { isSubscribed: true, isLoading: false },
  denied: { isSubscribed: false, isLoading: false },
  checking: { isSubscribed: null, isLoading: true },
  unknown: { isSubscribed: null, isLoading: false },
};

export function subscriptionAnswer(access: PremiumAccess): SubscriptionAnswer {
  return ANSWERS[access];
}
