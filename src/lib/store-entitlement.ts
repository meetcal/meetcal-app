import Purchases from 'react-native-purchases';

import type { ConfirmedEntitlement } from '@/lib/confirmed-entitlement';
import { isNetworkAvailable } from '@/lib/networkUtils';
import {
  isSubscribedPlan,
  planFromCustomerInfo,
  simulatedPlan,
  type StorePlan,
} from '@/lib/subscription-status';

const MAX_IDENTITY_ATTEMPTS = 3;

export type StoreEntitlement = { plan: StorePlan; confirmation: ConfirmedEntitlement | null };

export async function currentAppUserId(): Promise<string | null> {
  try {
    const id = await Purchases.getAppUserID();
    return typeof id === 'string' && id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

export async function canReadEntitlement(): Promise<boolean> {
  return simulatedPlan() !== null || (await isNetworkAvailable());
}

export async function readEntitlement(): Promise<StoreEntitlement> {
  const simulated = simulatedPlan();
  if (simulated !== null) {
    return {
      plan: simulated,
      confirmation: { appUserId: null, isSubscribed: isSubscribedPlan(simulated), simulated: true },
    };
  }

  for (let attempt = 0; attempt < MAX_IDENTITY_ATTEMPTS; attempt += 1) {
    const requestedFor = await currentAppUserId();
    const plan = planFromCustomerInfo(await Purchases.getCustomerInfo());
    const appUserId = await currentAppUserId();
    if (requestedFor === appUserId) {
      const confirmation = appUserId === null ? null : { appUserId, isSubscribed: isSubscribedPlan(plan) };
      return { plan, confirmation };
    }
  }
  throw new Error('RevenueCat user kept changing during the subscription check');
}
