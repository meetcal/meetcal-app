import * as Effect from 'effect/Effect';
import Purchases from 'react-native-purchases';

import type { ConfirmedEntitlement } from '@/lib/confirmed-entitlement';
import { logged } from '@/lib/device-storage';
import { attempting, bugsAsFailures } from '@/lib/effects';
import { devLog } from '@/lib/logger';
import { type AppAccount, storeEntitlement, type StoreEntitlement, storeIsReachable, storeUserId } from '@/lib/store-entitlement';
import { storedStatus } from '@/lib/subscription-cache';
import { isSubscribedPlan, planFromCustomerInfo, UNKNOWN_SUBSCRIPTION, type SubscriptionStatus } from '@/lib/subscription-status';

interface SubscriptionAnswers {
  publishEntitlement: (entitlement: StoreEntitlement) => Effect.Effect<void>;
  publish: (status: SubscriptionStatus) => void;
}

interface SubscriptionCheck extends SubscriptionAnswers {
  account: AppAccount;
  isCurrent: () => boolean;
  confirmed: ConfirmedEntitlement | null;
  shownMeanwhile: SubscriptionStatus | null;
}

interface PurchaseRestore extends SubscriptionAnswers {
  currentAccount: () => AppAccount;
}

const storeAnswered = Effect.fnUntraced(function* ({ account, isCurrent, publishEntitlement }: SubscriptionCheck) {
  if (!(yield* storeIsReachable)) {
    devLog('No network available, using the stored subscription');
    return false;
  }
  if (isCurrent()) yield* publishEntitlement(yield* storeEntitlement(account, isCurrent));
  return true;
});

const isConfirmedFree = Effect.fnUntraced(function* (confirmed: ConfirmedEntitlement | null) {
  return confirmed?.isSubscribed === false && confirmed.appUserId === (yield* storeUserId);
});

export const subscriptionChecked = Effect.fnUntraced(function* (check: SubscriptionCheck) {
  const isSettled = yield* storeAnswered(check).pipe(
    bugsAsFailures,
    Effect.catch((failure) =>
      check.isCurrent()
        ? logged('Failed to check subscription status:')(failure).pipe(Effect.as(false))
        : Effect.succeed(true),
    ),
  );
  if (isSettled) return;
  const keepsShown = yield* isConfirmedFree(check.confirmed);
  check.publish(keepsShown && check.shownMeanwhile ? check.shownMeanwhile : yield* storedStatus(check.account));
});

const storePurchasesRestored = Effect.fnUntraced(function* ({ publishEntitlement, publish }: SubscriptionAnswers) {
  const appUserId = yield* storeUserId;
  const plan = planFromCustomerInfo(yield* attempting(() => Purchases.restorePurchases()));
  if (!appUserId || appUserId !== (yield* storeUserId)) {
    publish(UNKNOWN_SUBSCRIPTION);
    return false;
  }
  const isSubscribed = isSubscribedPlan(plan);
  yield* publishEntitlement({ plan, confirmation: { appUserId, isSubscribed } });
  return isSubscribed;
});

export const purchasesRestored = (restore: PurchaseRestore): Effect.Effect<boolean> =>
  storePurchasesRestored(restore).pipe(
    bugsAsFailures,
    Effect.tapError(logged('Failed to restore purchases:')),
    Effect.catch(() => storedStatus(restore.currentAccount()).pipe(Effect.map(restore.publish), Effect.as(false))),
  );
