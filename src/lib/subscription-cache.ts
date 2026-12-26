import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

import { isRecord } from '@/lib/is-record';
import { readOldFormat } from '@/lib/old-formats';
import { currentAppUserId, type AppAccount } from '@/lib/store-entitlement';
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

async function moveLegacySubscription(appUserId: string | null): Promise<StoredSubscription | null> {
  const raw = await AsyncStorage.getItem(LEGACY_SUBSCRIPTION_CACHE_KEY).catch(() => null);
  if (raw === null) return null;
  const parsed = parseStoredSubscription(raw);
  const moved = parsed ? { ...parsed, ...(appUserId ? { appUserId } : {}) } : null;
  if (moved) {
    await SecureStore.setItemAsync(SUBSCRIPTION_CACHE_KEY, JSON.stringify(moved));
  }
  await AsyncStorage.removeItem(LEGACY_SUBSCRIPTION_CACHE_KEY).catch(() => undefined);
  return moved;
}

async function readStoredSubscription(account: AppAccount): Promise<StoredSubscription | null> {
  const appUserId = account ?? (await currentAppUserId());
  if (appUserId === null) return null;
  const stored = parseStoredSubscription(await SecureStore.getItemAsync(SUBSCRIPTION_CACHE_KEY));
  if (stored) {
    return stored.appUserId === appUserId ? stored : null;
  }
  return readOldFormat('subscriptionCacheInAsyncStorage', () => moveLegacySubscription(appUserId));
}

export async function readStoredStatus(account: AppAccount): Promise<SubscriptionStatus> {
  if (simulatedPlan() !== null || account === null) return UNKNOWN_SUBSCRIPTION;
  try {
    const stored = await readStoredSubscription(account);
    if (!stored?.isSubscribed) return UNKNOWN_SUBSCRIPTION;
    return {
      kind: 'known',
      isSubscribed: stored.isSubscribed,
      plan: stored.subscriptionType,
      stale: Date.now() - stored.timestamp > SUBSCRIPTION_CACHE_EXPIRY_MS,
    };
  } catch (error) {
    console.error('Error reading the stored subscription:', error);
    return UNKNOWN_SUBSCRIPTION;
  }
}

export async function storePlan(plan: StorePlan, confirmedFor: string | null): Promise<void> {
  if (simulatedPlan() !== null) return;
  try {
    const appUserId = confirmedFor ?? (await currentAppUserId());
    const stored: StoredSubscription = {
      isSubscribed: isSubscribedPlan(plan),
      subscriptionType: plan,
      timestamp: Date.now(),
      ...(appUserId ? { appUserId } : {}),
    };
    await SecureStore.setItemAsync(SUBSCRIPTION_CACHE_KEY, JSON.stringify(stored));
  } catch (error) {
    console.error('Error storing the subscription:', error);
  }
}
