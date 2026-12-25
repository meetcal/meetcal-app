import type { CustomerInfo } from 'react-native-purchases';

import { getSimulatedSubscriptionStatus } from '@/config/development';

const SUBSCRIPTION_ENTITLEMENT_ID = 'Subscriptions';

export type StorePlan = 'free' | 'quarterly' | 'lifetime';

export type Plan = StorePlan | 'unknown';

export type SubscriptionStatus =
  | { kind: 'unknown' }
  | { kind: 'known'; isSubscribed: boolean; plan: Plan; stale: boolean };

export const UNKNOWN_SUBSCRIPTION: SubscriptionStatus = { kind: 'unknown' };

export function simulatedPlan(): StorePlan | null {
  const simulated = getSimulatedSubscriptionStatus();
  if (simulated === null) return null;
  return simulated ? 'quarterly' : 'free';
}

export function planFromCustomerInfo(info: CustomerInfo): StorePlan {
  const simulated = simulatedPlan();
  if (simulated !== null) return simulated;
  const entitlement = info.entitlements.active[SUBSCRIPTION_ENTITLEMENT_ID];
  if (!entitlement) return 'free';
  return entitlement.productIdentifier.includes('lifetime') ? 'lifetime' : 'quarterly';
}

export const isSubscribedPlan = (plan: StorePlan): boolean => plan !== 'free';

export function confirmedStatus(plan: StorePlan): SubscriptionStatus {
  return { kind: 'known', isSubscribed: isSubscribedPlan(plan), plan, stale: false };
}
