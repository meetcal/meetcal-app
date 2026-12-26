import Purchases from 'react-native-purchases';

import type { ConfirmedEntitlement } from '@/lib/confirmed-entitlement';
import { isNetworkAvailable } from '@/lib/networkUtils';
import { signInToPurchases, signOutOfPurchases } from '@/lib/purchases-account';
import {
  isSubscribedPlan,
  planFromCustomerInfo,
  simulatedPlan,
  type StorePlan,
} from '@/lib/subscription-status';

const MAX_IDENTITY_ATTEMPTS = 3;

export type AppAccount = string | null | undefined;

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

async function matchPurchasesAccount(account: AppAccount, isCurrent: () => boolean): Promise<void> {
  if (account === null) await signOutOfPurchases(isCurrent);
  else if (account !== undefined && (await currentAppUserId()) !== account) await signInToPurchases(account, isCurrent);
}

export async function readEntitlement(account: AppAccount, isCurrent: () => boolean): Promise<StoreEntitlement> {
  const simulated = simulatedPlan();
  if (simulated !== null) {
    return {
      plan: simulated,
      confirmation: { appUserId: null, isSubscribed: isSubscribedPlan(simulated), simulated: true },
    };
  }

  for (let attempt = 0; attempt < MAX_IDENTITY_ATTEMPTS; attempt += 1) {
    await matchPurchasesAccount(account, isCurrent);
    const requestedFor = await currentAppUserId();
    const plan = planFromCustomerInfo(await Purchases.getCustomerInfo());
    const appUserId = await currentAppUserId();
    if (appUserId !== null && requestedFor === appUserId && (account ?? appUserId) === appUserId) {
      return { plan, confirmation: { appUserId, isSubscribed: isSubscribedPlan(plan) } };
    }
  }
  throw new Error('Could not confirm the RevenueCat user during the subscription check');
}
