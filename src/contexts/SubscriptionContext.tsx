import { isRecord } from '@/lib/is-record';
import { createContext, useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import Purchases, { CustomerInfo } from 'react-native-purchases';
import { OneSignal } from 'react-native-onesignal';
import { getSimulatedSubscriptionStatus } from '@/config/development';
import { isNetworkAvailable, subscribeToNetworkChanges } from '@/lib/networkUtils';
import { devLog, devWarn } from '@/lib/logger';
import { SUBSCRIPTION_ENTITLEMENT_ID } from '@/lib/premium-intent';
import type { ConfirmedEntitlement } from '@/lib/confirmed-entitlement';

type SubscriptionContextType = {
  isSubscribed: boolean | null;
  subscriptionType: 'free' | 'quarterly' | 'lifetime' | 'unknown' | null;
  isLoading: boolean;
  restorePurchases: () => Promise<boolean>;
  recheckSubscription: () => void;
  isUsingStaleCache: boolean;
  lastSyncTimestamp: number | null;
  confirmedEntitlement: ConfirmedEntitlement | null;
};

interface SubscriptionCacheData {
  isSubscribed: boolean;
  subscriptionType: 'free' | 'quarterly' | 'lifetime' | 'unknown';
  timestamp: number;
  appUserId?: string;
}

type SubscriptionCacheEntry = SubscriptionCacheData & {
  isExpired: boolean;
};

const SUBSCRIPTION_CACHE_KEY = 'subscription_cache_v3';
const LEGACY_SUBSCRIPTION_CACHE_KEY = 'subscription_cache_v2';
const SUBSCRIPTION_CACHE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

function parseSubscriptionCache(raw: string | null): SubscriptionCacheData | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const record = parsed;
  if (typeof record.isSubscribed !== 'boolean') return null;
  if (typeof record.timestamp !== 'number' || !Number.isFinite(record.timestamp)) return null;
  const type = record.subscriptionType;
  const subscriptionType: SubscriptionCacheData['subscriptionType'] =
    type === 'free' || type === 'quarterly' || type === 'lifetime' || type === 'unknown'
      ? type
      : 'unknown';
  return {
    isSubscribed: record.isSubscribed,
    subscriptionType,
    timestamp: record.timestamp,
    ...(typeof record.appUserId === 'string' ? { appUserId: record.appUserId } : {}),
  };
}

async function currentAppUserId(): Promise<string | null> {
  try {
    const id = await Purchases.getAppUserID();
    return typeof id === 'string' && id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

async function readSubscriptionCache(): Promise<SubscriptionCacheData | null> {
  const appUserId = await currentAppUserId();
  const secure = parseSubscriptionCache(await SecureStore.getItemAsync(SUBSCRIPTION_CACHE_KEY));
  if (secure) {
    if (appUserId !== null && secure.appUserId !== appUserId) return null;
    return secure;
  }

  const legacyRaw = await AsyncStorage.getItem(LEGACY_SUBSCRIPTION_CACHE_KEY).catch(() => null);
  if (legacyRaw === null) return null;
  const parsedLegacy = parseSubscriptionCache(legacyRaw);
  const legacy = parsedLegacy
    ? { ...parsedLegacy, ...(appUserId ? { appUserId } : {}) }
    : null;
  if (legacy) {
    await SecureStore.setItemAsync(SUBSCRIPTION_CACHE_KEY, JSON.stringify(legacy));
  }
  await AsyncStorage.removeItem(LEGACY_SUBSCRIPTION_CACHE_KEY).catch(() => undefined);
  return legacy;
}

async function writeSubscriptionCache(data: SubscriptionCacheData): Promise<void> {
  const appUserId = data.appUserId ?? (await currentAppUserId());
  await SecureStore.setItemAsync(
    SUBSCRIPTION_CACHE_KEY,
    JSON.stringify(appUserId ? { ...data, appUserId } : data),
  );
}

const INITIAL_REFRESH_DELAY_MS = 8000;

const MAX_IDENTITY_ATTEMPTS = 3;

async function checkEntitlementStatus(customerInfo: CustomerInfo): Promise<[boolean, 'free' | 'quarterly' | 'lifetime']> {
  const simulatedStatus = getSimulatedSubscriptionStatus();
  if (simulatedStatus !== null) {
    devLog('Using simulated subscription status:', simulatedStatus);
    return [simulatedStatus, simulatedStatus ? 'quarterly' : 'free'];
  }

  const hasActiveEntitlement = customerInfo.entitlements.active[SUBSCRIPTION_ENTITLEMENT_ID] != null;
  let subscriptionType: 'free' | 'quarterly' | 'lifetime' = 'free';

  if (hasActiveEntitlement) {
    const entitlement = customerInfo.entitlements.active[SUBSCRIPTION_ENTITLEMENT_ID];
    if (entitlement?.productIdentifier.includes('lifetime')) {
      subscriptionType = 'lifetime';
    } else {
      subscriptionType = 'quarterly';
    }
  }

  devLog('Checking entitlement status:', { hasActiveEntitlement, subscriptionType });

  return [hasActiveEntitlement, subscriptionType];
}

const SubscriptionContext = createContext<SubscriptionContextType | undefined>(undefined);

export function SubscriptionProvider({ children }: { children: React.ReactNode }) {
  const [isSubscribed, setIsSubscribed] = useState<boolean | null>(null);
  const [subscriptionType, setSubscriptionType] = useState<'free' | 'quarterly' | 'lifetime' | 'unknown' | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isUsingStaleCache, setIsUsingStaleCache] = useState(false);
  const [lastSyncTimestamp, setLastSyncTimestamp] = useState<number | null>(null);
  const [confirmedEntitlement, setConfirmedEntitlement] = useState<ConfirmedEntitlement | null>(null);
  const confirmedMembershipRef = useRef<{
    subscribed: boolean;
    type: 'free' | 'quarterly' | 'lifetime';
  } | null>(null);

  const generationRef = useRef(0);
  const beginAnswer = useCallback(() => {
    generationRef.current += 1;
    return generationRef.current;
  }, []);
  const isCurrentAnswer = useCallback(
    (generation: number) => generation === generationRef.current,
    [],
  );
  const cacheWriteRef = useRef<Promise<void>>(Promise.resolve());

  const syncOneSignalMembershipTags = useCallback(async (
    subscribed: boolean,
    type: 'free' | 'quarterly' | 'lifetime'
  ) => {
    try {
      const [oneSignalExternalId, revenueCatAppUserId] = await Promise.all([
        OneSignal.User.getExternalId(),
        Purchases.getAppUserID(),
      ]);

      if (!oneSignalExternalId || oneSignalExternalId !== revenueCatAppUserId) {
        return;
      }

      OneSignal.User.addTags({
        is_paid_member: subscribed ? 'true' : 'false',
        membership_type: subscribed ? type : 'free',
      });
    } catch (error) {
      console.warn('Failed to sync OneSignal membership tags:', error);
    }
  }, []);

  const confirmationRef = useRef(0);
  const confirmEntitlement = useCallback(async () => {
    const confirmation = ++confirmationRef.current;
    const simulatedStatus = getSimulatedSubscriptionStatus();
    if (simulatedStatus !== null) {
      setConfirmedEntitlement({ appUserId: null, isSubscribed: simulatedStatus, simulated: true });
      return;
    }
    try {
      const requestedFor = await currentAppUserId();
      const info = await Purchases.getCustomerInfo();
      const answeredFor = await currentAppUserId();
      if (confirmation !== confirmationRef.current) return;
      if (!answeredFor || requestedFor !== answeredFor) return;
      const isSubscribed = info.entitlements.active[SUBSCRIPTION_ENTITLEMENT_ID] != null;
      setConfirmedEntitlement({ appUserId: answeredFor, isSubscribed });
    } catch (error) {
      devWarn('Could not confirm the entitlement for this user', error);
    }
  }, []);

  const recordConfirmedMembership = useCallback((
    subscribed: boolean,
    type: 'free' | 'quarterly' | 'lifetime',
    confirmedFor: string | null,
  ) => {
    confirmedMembershipRef.current = { subscribed, type };
    if (confirmedFor) {
      confirmationRef.current += 1;
      setConfirmedEntitlement({ appUserId: confirmedFor, isSubscribed: subscribed });
    } else {
      setConfirmedEntitlement(null);
      void confirmEntitlement();
    }
    void syncOneSignalMembershipTags(subscribed, type);
  }, [confirmEntitlement, syncOneSignalMembershipTags]);

  useEffect(() => {
    const retryMembershipTagSync = () => {
      const membership = confirmedMembershipRef.current;
      if (membership) {
        void syncOneSignalMembershipTags(
          membership.subscribed,
          membership.type
        );
      }
    };

    OneSignal.User.addEventListener('change', retryMembershipTagSync);
    return () => {
      OneSignal.User.removeEventListener('change', retryMembershipTagSync);
    };
  }, [syncOneSignalMembershipTags]);

  const saveSubscriptionCache = useCallback((
    generation: number,
    subscribed: boolean,
    type: 'free' | 'quarterly' | 'lifetime',
    appUserId?: string | null,
  ): Promise<void> => {
    const write = cacheWriteRef.current.then(async () => {
      if (!isCurrentAnswer(generation)) return;
      try {
        const cacheData: SubscriptionCacheData = {
          isSubscribed: subscribed,
          subscriptionType: type,
          timestamp: Date.now(),
          ...(appUserId ? { appUserId } : {}),
        };
        await writeSubscriptionCache(cacheData);
        if (!isCurrentAnswer(generation)) return;
        setLastSyncTimestamp(cacheData.timestamp);
        setIsUsingStaleCache(false);
        devLog('Subscription cache saved:', cacheData);
      } catch (error) {
        console.error('Error saving subscription cache:', error);
      }
    });
    cacheWriteRef.current = write;
    return write;
  }, [isCurrentAnswer]);

  const getSubscriptionCache = async (
    markStaleCache = false
  ): Promise<SubscriptionCacheEntry | null> => {
    try {
      const cacheData = await readSubscriptionCache();
      if (!cacheData) return null;
      const now = Date.now();
      const isExpired = now - cacheData.timestamp > SUBSCRIPTION_CACHE_EXPIRY_MS;

      if (isExpired && markStaleCache) {
        devLog('Subscription cache expired (older than 7 days), using stale');
        setIsUsingStaleCache(true);
      }

      setLastSyncTimestamp(cacheData.timestamp);
      if (!isExpired || markStaleCache) {
        setIsUsingStaleCache(isExpired);
      }
      return { ...cacheData, isExpired };
    } catch (error) {
      console.error('Error getting subscription cache:', error);
      return null;
    }
  };

  const checkSubscriptionStatus = useEffectEvent(async () => {
    const generation = beginAnswer();
    try {
      devLog('Checking subscription status...');
      setIsLoading(true);

      const simulatedStatus = getSimulatedSubscriptionStatus();
      if (simulatedStatus !== null) {
        devLog('Using simulated subscription status:', simulatedStatus);
        const type = simulatedStatus ? 'quarterly' : 'free';
        setIsSubscribed(simulatedStatus);
        setConfirmedEntitlement({ appUserId: null, isSubscribed: simulatedStatus, simulated: true });
        setSubscriptionType(type);
        setIsLoading(false);
        await saveSubscriptionCache(generation, simulatedStatus, type);
        return;
      }

      const hasNetwork = await isNetworkAvailable();
      if (!isCurrentAnswer(generation)) return;

      if (!hasNetwork) {
        devLog('No network available, using cached subscription data');
        const cached = await getSubscriptionCache(true);
        if (!isCurrentAnswer(generation)) return;
        if (cached) {
          setIsSubscribed(cached.isSubscribed);
          setSubscriptionType(cached.subscriptionType);
        } else {
          devWarn('No network and no cache available, setting unknown state');
          setIsSubscribed(null);
          setSubscriptionType('unknown');
        }
        setIsLoading(false);
        return;
      }

      for (let attempt = 0; attempt < MAX_IDENTITY_ATTEMPTS; attempt += 1) {
        const requestedFor = await currentAppUserId();
        const customerInfo = await Purchases.getCustomerInfo();
        if (!isCurrentAnswer(generation)) return;
        const answeredFor = await currentAppUserId();
        if (!isCurrentAnswer(generation)) return;
        if (requestedFor !== answeredFor) {
          devLog('RevenueCat user changed during the subscription check, asking again');
          continue;
        }

        const [hasActiveSubscription, type] = await checkEntitlementStatus(customerInfo);
        devLog('Real subscription status:', { hasActiveSubscription, type });

        recordConfirmedMembership(hasActiveSubscription, type, answeredFor);
        setIsSubscribed(hasActiveSubscription);
        setSubscriptionType(type);
        setIsLoading(false);
        await saveSubscriptionCache(generation, hasActiveSubscription, type, answeredFor);
        return;
      }
      throw new Error('RevenueCat user kept changing during the subscription check');
    } catch (error) {
      if (!isCurrentAnswer(generation)) return;
      console.error('Failed to check subscription status:', error);
      const cached = await getSubscriptionCache(false);
      if (!isCurrentAnswer(generation)) return;
      if (cached) {
        setIsSubscribed(cached.isSubscribed);
        setSubscriptionType(cached.subscriptionType);
        setIsUsingStaleCache(cached.isExpired);
      } else {
        devWarn('Error checking subscription and no cache available, setting unknown state');
        setIsSubscribed(null);
        setSubscriptionType('unknown');
        setIsUsingStaleCache(false);
      }
      setIsLoading(false);
    }
  });

  useEffect(() => {
    let refreshTimeout: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const initializeStatus = async () => {
      const startGeneration = generationRef.current;
      setIsLoading(true);
      try {
        const simulatedStatus = getSimulatedSubscriptionStatus();
        if (simulatedStatus !== null) {
          const type = simulatedStatus ? 'quarterly' : 'free';
          setIsSubscribed(simulatedStatus);
          setConfirmedEntitlement({ appUserId: null, isSubscribed: simulatedStatus, simulated: true });
          setSubscriptionType(type);
          setIsLoading(false);
          return;
        }

        const cached = await getSubscriptionCache(false);
        if (cancelled) return;
        const superseded = generationRef.current !== startGeneration;
        if (superseded) {
        } else if (cached) {
          setIsSubscribed(cached.isSubscribed);
          setSubscriptionType(cached.subscriptionType);
        } else {
          setIsSubscribed(null);
          setSubscriptionType('unknown');
        }

        if (cached?.isExpired && !superseded) {
          setIsUsingStaleCache(true);
        }

        if (!cached && !superseded) {
          void checkSubscriptionStatus();
          return;
        }
        if (!superseded) setIsLoading(false);

        refreshTimeout = setTimeout(() => {
          if (!cancelled) {
            void checkSubscriptionStatus();
          }
        }, INITIAL_REFRESH_DELAY_MS);
      } catch (error) {
        console.error('Failed to initialize subscription status:', error);
        if (!cancelled) setIsLoading(false);
      }
    };

    void initializeStatus();

    return () => {
      cancelled = true;
      if (refreshTimeout) {
        clearTimeout(refreshTimeout);
      }
    };
  }, []);

  useEffect(() => {
    let customerInfoUpdateListener: (() => void) | undefined;

    const setupListener = async () => {
      try {
        const publishCustomerInfo = async (info: CustomerInfo) => {
          const generation = beginAnswer();
          devLog('Customer info updated. Active entitlements:', Object.keys(info.entitlements.active));
          setIsLoading(true);
          const [hasActiveSubscription, type] = await checkEntitlementStatus(info);
          if (!isCurrentAnswer(generation)) return;
          devLog('Subscription update received:', { hasActiveSubscription, type });

          recordConfirmedMembership(hasActiveSubscription, type, null);
          setIsSubscribed(hasActiveSubscription);
          setSubscriptionType(type);
          setIsLoading(false);
          await saveSubscriptionCache(generation, hasActiveSubscription, type);
        };

        const listener = (info: CustomerInfo) => {
          void publishCustomerInfo(info);
        };
        Purchases.addCustomerInfoUpdateListener(listener);
        customerInfoUpdateListener = () => {
          Purchases.removeCustomerInfoUpdateListener(listener);
        };
      } catch (error) {
        console.error('Failed to setup customer info listener:', error);
        setIsLoading(false);
      }
    };

    void setupListener();

    return () => {
      if (customerInfoUpdateListener) {
        customerInfoUpdateListener();
      }
    };
  }, [recordConfirmedMembership, beginAnswer, isCurrentAnswer, saveSubscriptionCache]);

  const lastConnectedRef = useRef<boolean | null>(null);
  const onNetworkChange = useEffectEvent(async (isConnected: boolean) => {
    devLog('Network state changed:', isConnected);
    const wasConnected = lastConnectedRef.current;
    lastConnectedRef.current = isConnected;
    if (!isConnected || wasConnected === true || isLoading) return;

    if (isUsingStaleCache || isSubscribed === null) {
      devLog('Network restored with a stale or unknown entitlement, refreshing subscription...');
      await checkSubscriptionStatus();
    }
  });
  useEffect(() => {
    const unsubscribe = subscribeToNetworkChanges((isConnected) => {
      void onNetworkChange(isConnected);
    });

    return () => {
      unsubscribe();
    };
  }, []);

  const [recheckRequest, setRecheckRequest] = useState(0);
  useEffect(() => {
    if (recheckRequest === 0) return;
    void checkSubscriptionStatus();
  }, [recheckRequest]);
  const recheckSubscription = useCallback(() => {
    setRecheckRequest((count) => count + 1);
  }, []);

  const setSubscribed = useCallback(async (
    generation: number,
    value: boolean,
    type: 'free' | 'quarterly' | 'lifetime',
  ) => {
    if (!isCurrentAnswer(generation)) return;
    try {
      recordConfirmedMembership(value, type, null);
      setIsSubscribed(value);
      setSubscriptionType(type);
      setIsLoading(false);
      await saveSubscriptionCache(generation, value, type);
    } catch (e) {
      console.error('Failed to save subscription status:', e);
    }
  }, [isCurrentAnswer, recordConfirmedMembership, saveSubscriptionCache]);

  const restorePurchases = useCallback(async (): Promise<boolean> => {
    try {
      devLog('Attempting to restore purchases...');
      const customerInfo = await Purchases.restorePurchases();
      const generationAfterTheStoreAnswered = beginAnswer();
      const [hasActiveSubscription, type] = await checkEntitlementStatus(customerInfo);
      devLog('Restore purchases result:', { hasActiveSubscription, type });

      await setSubscribed(generationAfterTheStoreAnswered, hasActiveSubscription, type);
      return hasActiveSubscription;
    } catch (error) {
      console.error('Failed to restore purchases:', error);
      return false;
    }
  }, [beginAnswer, setSubscribed]);

  const value = useMemo<SubscriptionContextType>(
    () => ({
      isSubscribed,
      subscriptionType,
      isLoading,
      restorePurchases,
      recheckSubscription,
      isUsingStaleCache,
      lastSyncTimestamp,
      confirmedEntitlement,
    }),
    [
      isSubscribed,
      subscriptionType,
      isLoading,
      restorePurchases,
      recheckSubscription,
      isUsingStaleCache,
      lastSyncTimestamp,
      confirmedEntitlement,
    ],
  );

  return (
    <SubscriptionContext.Provider value={value}>
      {children}
    </SubscriptionContext.Provider>
  );
}

export function useSubscription() {
  const context = useContext(SubscriptionContext);
  if (context === undefined) {
    throw new Error('useSubscription must be used within a SubscriptionProvider');
  }
  return context;
} 
