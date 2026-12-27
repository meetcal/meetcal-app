import { isRecord } from '@/lib/is-record';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { joined, type Flights } from '@/lib/data/flights';
import { decoding, logged, loggedAs, storage, type StorageFailed } from '@/lib/device-storage';
import { attempting, bugsAsFailures, promised } from '@/lib/effects';
import * as Effect from 'effect/Effect';
import * as SecureStore from 'expo-secure-store';
import { devLog } from './logger';

const AUTH_CACHE_KEY = 'auth_state_cache';
const CACHE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

const CACHE_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

const reads: Flights<AuthCacheData | null, StorageFailed> = new Map();
let readableRevision = -1;
let lastPersistedSignature: string | null = null;
let lastPersistedAt = 0;
let mutationRevision = 0;
let pendingVerification: { userId: string | null } | undefined;
const writesAndClearsInOrder = createWriteChain();
let clearFailed = false;

export interface AuthCacheData {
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

const discardInvalidHint = (revision: number) => attempting(() => removeCachedHint(revision)).pipe(
  Effect.catch(logged('Error getting cached auth state:')),
);

function validAge(timestamp: number) {
  const age = Date.now() - timestamp;
  return age >= -MAX_CLOCK_SKEW_MS && age <= CACHE_EXPIRY_MS;
}

const storedAuthHint = Effect.gen(function* () {
  yield* inTurn(writesAndClearsInOrder, Effect.void);
  if (clearFailed) return null;
  const readRevision = mutationRevision;
  const cachedData = yield* storage(() => SecureStore.getItemAsync(AUTH_CACHE_KEY));
  if (readRevision !== mutationRevision || !cachedData) return null;
  const parsed = yield* decoding((): unknown => JSON.parse(cachedData)).pipe(
    Effect.catch(loggedAs(undefined, 'Error getting cached auth state:')),
  );
  if (parsed === undefined) return null;
  if (!isAuthCacheData(parsed)) {
    console.warn('Invalid auth cache data structure, clearing cache');
    yield* discardInvalidHint(readRevision);
    return null;
  }
  if (!validAge(parsed.timestamp)) {
    if (parsed.timestamp > Date.now()) {
      devLog('Auth cache timestamp is implausibly far ahead of the device clock; not using it');
    } else {
      devLog('Auth cache expired (older than 7 days)');
      yield* discardInvalidHint(readRevision);
    }
    return null;
  }

  lastPersistedSignature = getAuthSignature(parsed.isSignedIn, parsed.userId);
  lastPersistedAt = parsed.timestamp;
  return parsed;
}).pipe(
  Effect.tap((hint) => Effect.sync(() => { readableRevision = hint ? mutationRevision : -1; })),
  Effect.tapError(logged('Error getting cached auth state:')),
);

function previousHint(previous: AuthCacheData | null) {
  if (!previous?.isSignedIn || readableRevision !== mutationRevision || !validAge(previous.timestamp)) return null;
  return lastPersistedAt === previous.timestamp && lastPersistedSignature === getAuthSignature(true, previous.userId)
    ? previous
    : null;
}

export const authHintForDisplay = (previous: AuthCacheData | null) =>
  joined(reads, AUTH_CACHE_KEY, storedAuthHint).pipe(
    Effect.map((hint) => ({ hint, readOnly: false })),
    Effect.catch(() => Effect.succeed({ hint: previousHint(previous), readOnly: true })),
  );

export function getCachedAuthState(): Promise<AuthCacheData | null> {
  return promised(authHintForDisplay(null).pipe(
    Effect.map(({ hint }) => hint),
    bugsAsFailures,
    Effect.catch(loggedAs(null, 'Error getting cached auth state:')),
  ));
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

