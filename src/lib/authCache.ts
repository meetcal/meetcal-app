import { isRecord } from '@/lib/is-record';
import { hintRemainingMs } from '@/lib/auth-hint';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { joined, type Flights } from '@/lib/data/flights';
import { decoding, logged, loggedAs, storage } from '@/lib/device-storage';
import { bugsAsFailures, promised } from '@/lib/effects';
import * as Effect from 'effect/Effect';
import * as AtomRef from 'effect/reactivity/AtomRef';
import * as SecureStore from 'expo-secure-store';
import { devLog } from './logger';

const AUTH_CACHE_KEY = 'auth_state_cache';
const CACHE_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

type HintReading = AuthCacheData | null | 'unavailable';
const reads: Flights<HintReading, never> = new Map();
let readableRevision = -1;
let lastPersistedSignature: string | null = null;
let lastPersistedAt = 0;
let mutationRevision = 0;
let pendingVerification: { userId: string | null } | undefined;
const writesAndClearsInOrder = createWriteChain();
let ignoreStoredHint = false;
const observedHint = AtomRef.make<HintReading | undefined>(undefined);
export const latestAuthHint: AtomRef.ReadonlyRef<HintReading | undefined> = observedHint;
const signedOut = AtomRef.make(false);
export const authSignedOut: AtomRef.ReadonlyRef<boolean> = signedOut;
let latestDecision = 0;
let pendingSignOut = false;

export interface AuthCacheData {
  isSignedIn: boolean;
  timestamp: number;
  userId?: string;
}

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

function beginMutation() {
  mutationRevision += 1;
  reads.clear();
  observedHint.set(undefined);
}

function recordDecision(isSignedIn: boolean) {
  pendingVerification = undefined;
  pendingSignOut = false;
  latestDecision += 1;
  if (!isSignedIn) signedOut.set(true);
  return latestDecision;
}

const saveHint = (data: AuthCacheData, decision?: number) =>
  storage(() => SecureStore.setItemAsync(AUTH_CACHE_KEY, JSON.stringify(data))).pipe(
    Effect.tapError(() => Effect.sync(() => {
      if (!data.isSignedIn && decision === latestDecision) pendingSignOut = true;
    })),
  );

const authStateCached = Effect.fnUntraced(function* (isSignedIn: boolean, userId?: string) {
  const decision = recordDecision(isSignedIn);
  const signature = getAuthSignature(isSignedIn, userId);
  yield* inTurn(writesAndClearsInOrder, Effect.gen(function* () {
    const age = Date.now() - lastPersistedAt;
    if (ignoreStoredHint || signature !== lastPersistedSignature || age < 0 || age >= CACHE_REFRESH_INTERVAL_MS) {
      beginMutation();
      const data: AuthCacheData = { isSignedIn, timestamp: Date.now(), userId };
      if (isSignedIn && signature !== lastPersistedSignature) {
        ignoreStoredHint = true;
        observedHint.set(null);
      }
      yield* saveHint(data, decision);
      lastPersistedSignature = signature;
      lastPersistedAt = data.timestamp;
      ignoreStoredHint = false;
      if (decision === latestDecision) observedHint.set(data);
      devLog('Auth state cached successfully');
    }
    if (decision === latestDecision) signedOut.set(!isSignedIn);
  })).pipe(Effect.catch(logged('Error caching auth state:')));
});

export function cacheAuthState(isSignedIn: boolean, userId?: string) {
  return promised(authStateCached(isSignedIn, userId));
}

export const signOutRetried = Effect.suspend(() => pendingSignOut ? authStateCached(false) : Effect.void);

export const verifiedAuthCached = Effect.fnUntraced(function* <E>(
  userId: string | null,
  connection: Effect.Effect<boolean | null, E>,
  isCurrent: () => boolean = () => true,
) {
  if (userId === '') return;
  if (pendingVerification?.userId !== userId) pendingVerification = { userId };
  const verification = pendingVerification;
  const online = yield* connection.pipe(Effect.catch(() => Effect.succeed(false)));
  if (!online || verification !== pendingVerification || !isCurrent()) return;
  yield* authStateCached(userId !== null, userId ?? undefined);
});

const hintRemoved = (expectedRevision?: number, signOutDecision?: number) => inTurn(writesAndClearsInOrder, Effect.gen(function* () {
  if (expectedRevision !== undefined && mutationRevision !== expectedRevision) return;
  beginMutation();
  lastPersistedSignature = null;
  lastPersistedAt = 0;
  observedHint.set(null);
  const removal = yield* Effect.result(storage(() => SecureStore.deleteItemAsync(AUTH_CACHE_KEY)));
  if (removal._tag === 'Failure') {
    ignoreStoredHint = true;
    yield* logged('Error clearing auth cache:')(removal.failure);
    if (signOutDecision === undefined) return;
    yield* saveHint({ isSignedIn: false, timestamp: Date.now() }, signOutDecision).pipe(
      Effect.catch(logged('Error overwriting auth cache after a failed clear:')),
    );
    return;
  }
  ignoreStoredHint = false;
  devLog('Auth cache cleared');
}));

export function clearAuthCache() {
  return promised(hintRemoved(undefined, recordDecision(false)));
}

const readHint = Effect.fnUntraced(function* (readRevision: number) {
  const cachedData = yield* storage(() => SecureStore.getItemAsync(AUTH_CACHE_KEY));
  if (ignoreStoredHint || readRevision !== mutationRevision || !cachedData) return null;
  const parsed = yield* decoding((): unknown => JSON.parse(cachedData)).pipe(
    Effect.catch(loggedAs(undefined, 'Error getting cached auth state:')),
  );
  if (parsed === undefined) return null;
  if (!isAuthCacheData(parsed)) {
    console.warn('Invalid auth cache data structure, clearing cache');
    yield* hintRemoved(readRevision);
    return null;
  }
  if (!hintRemainingMs(parsed.timestamp)) {
    if (parsed.timestamp > Date.now()) {
      devLog('Auth cache timestamp is implausibly far ahead of the device clock; not using it');
    } else {
      devLog('Auth cache expired (older than 7 days)');
      yield* hintRemoved(readRevision);
    }
    return null;
  }

  lastPersistedSignature = getAuthSignature(parsed.isSignedIn, parsed.userId);
  lastPersistedAt = parsed.timestamp;
  return parsed;
});

const storedAuthHint = Effect.gen(function* () {
  yield* inTurn(writesAndClearsInOrder, Effect.void);
  const revision = mutationRevision;
  const result = yield* readHint(revision).pipe(
    bugsAsFailures,
    Effect.catch(loggedAs('unavailable' as const, 'Error getting cached auth state:')),
  );
  if (revision !== mutationRevision) return null;
  if (result !== 'unavailable') readableRevision = result ? revision : -1;
  observedHint.set(result);
  return result;
});

function previousHint(previous: AuthCacheData | null) {
  if (!previous?.isSignedIn || readableRevision !== mutationRevision || !hintRemainingMs(previous.timestamp)) return null;
  return lastPersistedAt === previous.timestamp && lastPersistedSignature === getAuthSignature(true, previous.userId)
    ? previous
    : null;
}

export function displayedAuthHint(read: HintReading, previous: AuthCacheData | null) {
  return read === 'unavailable' ? { hint: previousHint(previous), readOnly: true } : { hint: read, readOnly: false };
}

export const authHintForDisplay = (previous: AuthCacheData | null) =>
  joined(reads, AUTH_CACHE_KEY, storedAuthHint).pipe(Effect.map((read) => displayedAuthHint(read, previous)));
