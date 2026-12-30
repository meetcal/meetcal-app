import * as Effect from "effect/Effect";
import { OneSignal } from "react-native-onesignal";
import Purchases from "react-native-purchases";

import { accountEmailSubscribedOnce } from "@/lib/account-email";
import { logged } from "@/lib/device-storage";
import { attempting, bugsAsFailures } from "@/lib/effects";
import { accountAgeAwaited, isKnownMinor, isKnownUnder13 } from "@/lib/known-age";
import {
  confirmRevenueCatIdentity,
  forgetRevenueCatIdentity,
  hasSubscriptionEntitlement,
  type PremiumIntent,
} from "@/lib/premium-intent";
import { signedInToPurchases, signedOutOfPurchases } from "@/lib/purchases-account";
import { tagOneSignalUserAsMeetCal } from "@/utils/oneSignalAppTag";

export type PushIds = { externalId?: string; onesignalId?: string };

type Account = { userId: string; email: string | undefined; getToken: () => Promise<string | null> };

type AccountEvents = {
  isCurrent: () => boolean;
  onPaywallDue: (intent: PremiumIntent) => void;
  onPurchasesSignedIn: () => void;
};

export const pushIdLinked = Effect.fnUntraced(function* (userId: string, isCurrent: () => boolean, seen: PushIds = {}) {
  const externalId = seen.externalId ?? (yield* attempting(() => OneSignal.User.getExternalId()));
  const pushId = seen.onesignalId ?? (yield* attempting(() => OneSignal.User.getOnesignalId()));
  if (!isCurrent() || externalId !== userId || !pushId) return;
  yield* attempting(() => Purchases.setAttributes({ $onesignalUserId: pushId }));
});

const emailShared = Effect.fnUntraced(function* ({ userId, email, getToken }: Account, isCurrent: () => boolean) {
  if (!email) return;
  yield* accountAgeAwaited(userId);
  if (!isCurrent() || isKnownUnder13()) return;
  const saved = yield* Effect.exit(attempting(() => Purchases.setEmail(email)));
  if (isCurrent() && !isKnownMinor()) yield* accountEmailSubscribedOnce({ userId, email, getToken }, isCurrent);
  yield* saved;
});

const reportedAsServiceSync = <A, E>(sync: Effect.Effect<A, E>) =>
  sync.pipe(bugsAsFailures, Effect.asVoid, Effect.catch(logged("Error syncing authenticated user services:")));

export const signedInToServices = Effect.fnUntraced(function* (
  { userId, email, getToken }: Account,
  { isCurrent, onPaywallDue, onPurchasesSignedIn }: AccountEvents,
) {
  forgetRevenueCatIdentity();
  const customerInfo = yield* signedInToPurchases(userId, isCurrent);
  if (customerInfo === null) return;
  const paywall = confirmRevenueCatIdentity(userId, hasSubscriptionEntitlement(customerInfo));
  if (paywall) onPaywallDue(paywall);

  if (isKnownUnder13()) return;
  onPurchasesSignedIn();
  OneSignal.login(userId);
  tagOneSignalUserAsMeetCal();

  const [linked] = yield* Effect.all([Effect.exit(pushIdLinked(userId, isCurrent)), emailShared({ userId, email, getToken }, isCurrent)], {
    concurrency: "unbounded",
  });
  yield* linked;
}, reportedAsServiceSync);

export const signedOutOfServices = Effect.fnUntraced(function* (isCurrent: () => boolean) {
  forgetRevenueCatIdentity();
  OneSignal.logout();
  tagOneSignalUserAsMeetCal();
  yield* signedOutOfPurchases(isCurrent);
}, reportedAsServiceSync);
