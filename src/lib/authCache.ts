import { isRecord } from '@/lib/is-record';
import { createWriteChain } from '@/lib/data/write-chain';
import * as SecureStore from 'expo-secure-store';
import { devLog } from './logger';

const AUTH_CACHE_KEY = 'auth_state_cache';
const CACHE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

const CACHE_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

let inFlightRead: Promise<AuthCacheData | null> | null = null;
let lastPersistedSignature: string | null = null;
let lastPersistedAt = 0;
let mutationRevision = 0;
let pendingVerification: { userId: string | null } | undefined;
const writesAndClearsInOrder = createWriteChain();
let clearFailed = false;

interface AuthCacheData {
  isSignedIn: boolean;
  timestamp: number;
  userId?: string;
}

const MAX_CLOCK_SKEW_MS = CACHE_EXPIRY_MS;

function isAuthCacheData(obj: unknown): obj is AuthCacheData {
  if (!isRecord(obj)) {
    return false;
  }
  const record = obj;
  return (
    typeof record.isSignedIn === 'boolean' &&
    typeof record.timestamp === 'number' &&
    Number.isFinite(record.timestamp) &&
    record.timestamp >= 0 &&
    (record.userId === undefined || typeof record.userId === 'string')
  );
}

function getAuthSignature(
  isSignedIn: boolean,
  userId?: string
): string {
  return JSON.stringify({
    isSignedIn,
    userId: userId ?? null,
  });
}

export async function cacheAuthState(
  isSignedIn: boolean,
  userId?: string
) {
  pendingVerification = undefined;
  const signature = getAuthSignature(isSignedIn, userId);
  await writesAndClearsInOrder(async () => {
    const age = Date.now() - lastPersistedAt;
    const alreadyPersistedAfterEarlierWritesSettled =
      signature === lastPersistedSignature && age >= 0 && age < CACHE_REFRESH_INTERVAL_MS;
    if (alreadyPersistedAfterEarlierWritesSettled) return;
    mutationRevision += 1;
    try {
      const cacheData: AuthCacheData = {
        isSignedIn,
        timestamp: Date.now(),
        userId,
      };
      await SecureStore.setItemAsync(AUTH_CACHE_KEY, JSON.stringify(cacheData));
      lastPersistedSignature = signature;
      lastPersistedAt = cacheData.timestamp;
      clearFailed = false;
      devLog('Auth state cached successfully');
    } catch (error) {
      console.error('Error caching auth state:', error);
    }
  });
}

export async function refreshAuthCacheForVerifiedUser(
  userId: string | null,
  isOnline: () => Promise<boolean | null>,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  if (userId === '') return;
  if (pendingVerification?.userId !== userId) pendingVerification = { userId };
  const verification = pendingVerification;
  const online = await isOnline().catch(() => false);
  if (!online || verification !== pendingVerification || !isCurrent()) return;
  if (userId === null) await cacheAuthState(false);
  else await cacheAuthState(true, userId);
}

export async function getCachedAuthState(): Promise<AuthCacheData | null> {
  if (inFlightRead) {
    return inFlightRead;
  }

  inFlightRead = (async () => {
  try {
    await writesAndClearsInOrder(async () => undefined);
    if (clearFailed) return null;
    const readRevision = mutationRevision;
    const cachedData = await SecureStore.getItemAsync(AUTH_CACHE_KEY);
    if (readRevision !== mutationRevision) return null;
    if (!cachedData) return null;

    const parsed: unknown = JSON.parse(cachedData);

    if (!isAuthCacheData(parsed)) {
      console.warn('Invalid auth cache data structure, clearing cache');
      await removeCachedHint(readRevision);
      return null;
    }

    const now = Date.now();

    if (parsed.timestamp > now + MAX_CLOCK_SKEW_MS) {
      devLog('Auth cache timestamp is implausibly far ahead of the device clock; not using it');
      return null;
    }

    const isExpired = now - parsed.timestamp > CACHE_EXPIRY_MS;

    if (isExpired) {
      devLog('Auth cache expired (older than 7 days)');
      await removeCachedHint(readRevision);
      return null;
    }

    lastPersistedSignature = getAuthSignature(
      parsed.isSignedIn,
      parsed.userId
    );
    lastPersistedAt = parsed.timestamp;
    return parsed;
  } catch (error) {
    console.error('Error getting cached auth state:', error);
    return null;
  } finally {
    inFlightRead = null;
  }
  })();

  return inFlightRead;
}

export function clearAuthCache() {
  pendingVerification = undefined;
  return removeCachedHint();
}

async function removeCachedHint(expectedRevision?: number) {
  await writesAndClearsInOrder(async () => {
    if (expectedRevision !== undefined && mutationRevision !== expectedRevision) return;
    mutationRevision += 1;
    lastPersistedSignature = null;
    lastPersistedAt = 0;
    try {
      await SecureStore.deleteItemAsync(AUTH_CACHE_KEY);
      clearFailed = false;
      devLog('Auth cache cleared');
    } catch (error) {
      console.error('Error clearing auth cache:', error);
      clearFailed = true;
      try {
        const signedOut: AuthCacheData = { isSignedIn: false, timestamp: Date.now() };
        await SecureStore.setItemAsync(AUTH_CACHE_KEY, JSON.stringify(signedOut));
      } catch (overwriteError) {
        console.error('Error overwriting auth cache after a failed clear:', overwriteError);
      }
    }
  });
}

