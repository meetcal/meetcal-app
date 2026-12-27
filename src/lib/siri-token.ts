import * as Effect from 'effect/Effect';
import * as SecureStore from 'expo-secure-store';

import { apiTokenRevoked, siriTokenIssued, type IssuedApiToken } from '@/lib/api/siri-tokens-api';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { decoding, logged, storage } from '@/lib/device-storage';
import { attempting, bugsAsFailures } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';

export const SIRI_TOKEN_KEY = 'siri_api_token';
export const SIRI_TOKEN_KEYCHAIN_SERVICE = 'meetcal.siri';
export const SIRI_TOKEN_RENEW_BEFORE_MS = 14 * 24 * 60 * 60 * 1000;
export const SIRI_TOKEN_RETRY_AFTER_MS = 60 * 60 * 1000;

const STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainService: SIRI_TOKEN_KEYCHAIN_SERVICE,
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export type StoredSiriToken = IssuedApiToken & { userId: string };

export type SiriTokenState = {
  isLoaded: boolean;
  userId: string | null;
  subscribed: boolean;
  getClerkToken: () => Promise<string | null>;
};

let siriTokenSyncs = createWriteChain();
let pendingRemovalId: string | null = null;
let retryAfter: { userId: string; at: number } | null = null;

function isStoredSiriToken(value: unknown): value is StoredSiriToken {
  if (!isRecord(value)) return false;
  const row = value;
  return (
    typeof row.token === 'string' &&
    row.token.length > 0 &&
    typeof row.tokenId === 'string' &&
    row.tokenId.length > 0 &&
    typeof row.userId === 'string' &&
    row.userId.length > 0 &&
    typeof row.expiresAt === 'number' &&
    Number.isFinite(row.expiresAt)
  );
}

const tokenDeleted = storage(() => SecureStore.deleteItemAsync(SIRI_TOKEN_KEY, STORE_OPTIONS));

const tokenStored = (token: StoredSiriToken | null) =>
  storage(() => SecureStore.setItemAsync(SIRI_TOKEN_KEY, JSON.stringify(token), STORE_OPTIONS));

export const storedSiriToken = Effect.gen(function* () {
  const raw = yield* storage(() => SecureStore.getItemAsync(SIRI_TOKEN_KEY, STORE_OPTIONS));
  if (raw === null) return null;
  const parsed = yield* decoding((): unknown => JSON.parse(raw)).pipe(Effect.catch(() => Effect.succeed(null)));
  if (isStoredSiriToken(parsed)) return parsed;
  console.warn('[siri-token] stored token is unreadable; deleting it');
  yield* tokenDeleted;
  return null;
});

const revokeQuietly = (stored: IssuedApiToken, now: number) =>
  stored.expiresAt <= now
    ? Effect.void
    : apiTokenRevoked(stored.token).pipe(
        bugsAsFailures,
        Effect.catch(logged('[siri-token] could not revoke the previous Siri token', 'warn')),
      );

const tokenCleared = tokenDeleted.pipe(Effect.catch(() => tokenStored(null)));

const endStoredToken = (stored: StoredSiriToken, now: number) =>
  tokenCleared.pipe(
    Effect.tapError(() => Effect.sync(() => {
      pendingRemovalId = stored.tokenId;
    })),
    Effect.ensuring(Effect.suspend(() => revokeQuietly(stored, now))),
  );

const replaceToken = Effect.fnUntraced(function* (userId: string, clerkToken: string, now: number) {
  const issued = yield* siriTokenIssued(clerkToken);
  yield* tokenStored({ ...issued, userId }).pipe(Effect.tapError(() => revokeQuietly(issued, now)));
});

const sync = Effect.fnUntraced(function* (state: SiriTokenState, clock: () => number) {
  const now = clock();
  if (!state.isLoaded) return;
  const { userId } = state;
  let stored = yield* storedSiriToken;
  if (stored?.tokenId === pendingRemovalId) {
    yield* tokenCleared;
    stored = null;
  }
  pendingRemovalId = null;
  if (stored && stored.userId !== userId) {
    yield* endStoredToken(stored, now);
    stored = null;
  }
  if (userId === null || !state.subscribed) return;
  if (stored && stored.expiresAt - now > SIRI_TOKEN_RENEW_BEFORE_MS) return;
  if (retryAfter && retryAfter.userId === userId && now < retryAfter.at) return;
  const clerkToken = yield* attempting(() => state.getClerkToken());
  if (!clerkToken) return;
  yield* replaceToken(userId, clerkToken, now).pipe(
    Effect.tapError(() => Effect.sync(() => {
      retryAfter = { userId, at: now + SIRI_TOKEN_RETRY_AFTER_MS };
    })),
  );
  retryAfter = null;
  if (stored) yield* revokeQuietly(stored, now);
});

export const siriTokenSynced = (state: SiriTokenState, now: () => number = Date.now) =>
  inTurn(siriTokenSyncs, sync(state, now)).pipe(
    bugsAsFailures,
    Effect.catch(logged('[siri-token] could not update the Siri token', 'warn')),
  );

export function resetSiriTokenForTests(): void {
  siriTokenSyncs = createWriteChain();
  pendingRemovalId = null;
  retryAfter = null;
}
