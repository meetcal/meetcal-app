import * as Effect from 'effect/Effect';
import * as SecureStore from 'expo-secure-store';

import { logged, loggedAs, removeStored, storage, storedText } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';
import { readOldFormat } from '@/lib/old-formats';
import { storeUserId, type AppAccount } from '@/lib/store-entitlement';
import {
  isSubscribedPlan,
  simulatedPlan,
  UNKNOWN_SUBSCRIPTION,
  type Plan,
  type StorePlan,
  type SubscriptionStatus,
} from '@/lib/subscription-status';

type StoredSubscription = {
  isSubscribed: boolean;
  subscriptionType: Plan;
  timestamp: number;
  appUserId?: string;
};

const SUBSCRIPTION_CACHE_KEY = 'subscription_cache_v3';
const LEGACY_SUBSCRIPTION_CACHE_KEY = 'subscription_cache_v2';
const SUBSCRIPTION_CACHE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

const subscriptionStored = (stored: StoredSubscription) =>
  storage(() => SecureStore.setItemAsync(SUBSCRIPTION_CACHE_KEY, JSON.stringify(stored)));

const STORED_PLANS: readonly Plan[] = ['free', 'quarterly', 'lifetime'];

function parseStoredSubscription(raw: string | null): StoredSubscription | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const { isSubscribed, subscriptionType, timestamp, appUserId } = parsed;
  if (typeof isSubscribed !== 'boolean') return null;
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return null;
  return {
    isSubscribed,
    subscriptionType: STORED_PLANS.find((plan) => plan === subscriptionType) ?? 'unknown',
    timestamp,
    ...(typeof appUserId === 'string' ? { appUserId } : {}),
  };
}

const legacySubscriptionMoved = Effect.fnUntraced(function* (appUserId: string) {
  const raw = yield* storedText(LEGACY_SUBSCRIPTION_CACHE_KEY).pipe(Effect.catch(() => Effect.succeed(null)));
  if (raw === null) return null;
  const parsed = parseStoredSubscription(raw);
  const moved = parsed ? { ...parsed, appUserId } : null;
  if (moved) yield* subscriptionStored(moved);
  yield* removeStored(LEGACY_SUBSCRIPTION_CACHE_KEY).pipe(Effect.ignore);
  return moved;
});

const storedSubscription = Effect.fnUntraced(function* (account: AppAccount) {
  const appUserId = account ?? (yield* storeUserId);
  if (appUserId === null) return null;
  const stored = parseStoredSubscription(yield* storage(() => SecureStore.getItemAsync(SUBSCRIPTION_CACHE_KEY)));
  if (stored) return stored.appUserId === appUserId ? stored : null;
  return yield* readOldFormat('subscriptionCacheInAsyncStorage', () => legacySubscriptionMoved(appUserId));
});

const statusOf = (stored: StoredSubscription | null): SubscriptionStatus =>
  stored?.isSubscribed
    ? {
        kind: 'known',
        isSubscribed: true,
        plan: stored.subscriptionType,
        stale: Date.now() - stored.timestamp > SUBSCRIPTION_CACHE_EXPIRY_MS,
      }
    : UNKNOWN_SUBSCRIPTION;

export const storedStatus = (account: AppAccount): Effect.Effect<SubscriptionStatus> =>
  Effect.suspend(() =>
    simulatedPlan() !== null || account === null
      ? Effect.succeed(UNKNOWN_SUBSCRIPTION)
      : storedSubscription(account).pipe(
          Effect.map(statusOf),
          bugsAsFailures,
          Effect.catch(loggedAs(UNKNOWN_SUBSCRIPTION, 'Error reading the stored subscription:')),
        ),
  );

export const planStored = Effect.fnUntraced(
  function* (plan: StorePlan, confirmedFor: string | null) {
    if (simulatedPlan() !== null) return;
    const appUserId = confirmedFor ?? (yield* storeUserId);
    yield* subscriptionStored({
      isSubscribed: isSubscribedPlan(plan),
      subscriptionType: plan,
      timestamp: Date.now(),
      ...(appUserId ? { appUserId } : {}),
    });
  },
  bugsAsFailures,
  Effect.catch(logged('Error storing the subscription:')),
);
