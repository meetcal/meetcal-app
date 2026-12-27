import * as Effect from 'effect/Effect';

import type { ConfirmedEntitlement } from '@/lib/confirmed-entitlement';
import { logged } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { devLog } from '@/lib/logger';
import { type AppAccount, storeEntitlement, type StoreEntitlement, storeIsReachable, storeUserId } from '@/lib/store-entitlement';
import { storedStatus } from '@/lib/subscription-cache';
import type { SubscriptionStatus } from '@/lib/subscription-status';

interface SubscriptionCheck {
  account: AppAccount;
  isCurrent: () => boolean;
  confirmed: ConfirmedEntitlement | null;
  shownMeanwhile: SubscriptionStatus | null;
  publishEntitlement: (entitlement: StoreEntitlement) => Effect.Effect<void>;
  publish: (status: SubscriptionStatus) => void;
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
