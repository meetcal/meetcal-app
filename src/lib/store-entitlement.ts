import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import Purchases from 'react-native-purchases';

import type { ConfirmedEntitlement } from '@/lib/confirmed-entitlement';
import { attempting } from '@/lib/effects';
import { isNetworkAvailable } from '@/lib/networkUtils';
import { signedInToPurchases, signedOutOfPurchases } from '@/lib/purchases-account';
import {
  isSubscribedPlan,
  planFromCustomerInfo,
  simulatedPlan,
  type StorePlan,
} from '@/lib/subscription-status';

const MAX_IDENTITY_ATTEMPTS = 3;

export type AppAccount = string | null | undefined;

export type StoreEntitlement = { plan: StorePlan; confirmation: ConfirmedEntitlement | null };

class StoreUserUnconfirmed extends Data.TaggedError('StoreUserUnconfirmed')<{ message: string }> {}

export const storeUserId: Effect.Effect<string | null> = attempting(() => Purchases.getAppUserID()).pipe(
  Effect.map((id) => (typeof id === 'string' && id.length > 0 ? id : null)),
  Effect.catch(() => Effect.succeed(null)),
);

export const storeIsReachable = Effect.suspend(() =>
  simulatedPlan() !== null ? Effect.succeed(true) : attempting(isNetworkAvailable),
);

const accountMatched = Effect.fnUntraced(function* (account: AppAccount, isCurrent: () => boolean) {
  if (account === null) yield* signedOutOfPurchases(isCurrent);
  else if (account !== undefined && (yield* storeUserId) !== account) yield* signedInToPurchases(account, isCurrent);
});

export const storeEntitlement = Effect.fnUntraced(function* (account: AppAccount, isCurrent: () => boolean) {
  const simulated = simulatedPlan();
  if (simulated !== null) {
    const confirmation = { appUserId: null, isSubscribed: isSubscribedPlan(simulated), simulated: true };
    return { plan: simulated, confirmation } satisfies StoreEntitlement;
  }

  for (let attempt = 0; attempt < MAX_IDENTITY_ATTEMPTS; attempt += 1) {
    yield* accountMatched(account, isCurrent);
    const requestedFor = yield* storeUserId;
    const plan = planFromCustomerInfo(yield* attempting(() => Purchases.getCustomerInfo()));
    const appUserId = yield* storeUserId;
    if (appUserId !== null && requestedFor === appUserId && (account ?? appUserId) === appUserId) {
      return { plan, confirmation: { appUserId, isSubscribed: isSubscribedPlan(plan) } } satisfies StoreEntitlement;
    }
  }
  return yield* new StoreUserUnconfirmed({ message: 'Could not confirm the RevenueCat user during the subscription check' });
});
