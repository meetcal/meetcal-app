import { isRecord } from '@/lib/is-record';
import { createWriteChain } from '@/lib/data/write-chain';
import * as SecureStore from 'expo-secure-store';

import { issueSiriToken, revokeApiToken, type IssuedApiToken } from '@/lib/api/siri-tokens-api';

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

export async function readStoredSiriToken(): Promise<StoredSiriToken | null> {
  const raw = await SecureStore.getItemAsync(SIRI_TOKEN_KEY, STORE_OPTIONS);
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (isStoredSiriToken(parsed)) return parsed;
  console.warn('[siri-token] stored token is unreadable; deleting it');
  await SecureStore.deleteItemAsync(SIRI_TOKEN_KEY, STORE_OPTIONS);
  return null;
}

async function revokeQuietly(stored: IssuedApiToken, now: number): Promise<void> {
  if (stored.expiresAt <= now) return;
  try {
    await revokeApiToken(stored.token);
  } catch (error) {
    console.warn('[siri-token] could not revoke the previous Siri token', error);
  }
}

async function endStoredToken(stored: StoredSiriToken, now: number): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(SIRI_TOKEN_KEY, STORE_OPTIONS);
  } catch {
    await SecureStore.setItemAsync(SIRI_TOKEN_KEY, 'null', STORE_OPTIONS);
  } finally {
    await revokeQuietly(stored, now);
  }
}

async function sync(state: SiriTokenState, now: number): Promise<void> {
  if (!state.isLoaded) return;
  let stored = await readStoredSiriToken();
  if (stored && stored.userId !== state.userId) {
    await endStoredToken(stored, now);
    stored = null;
  }
  if (state.userId === null || !state.subscribed) return;
  if (stored && stored.expiresAt - now > SIRI_TOKEN_RENEW_BEFORE_MS) return;
  if (retryAfter && retryAfter.userId === state.userId && now < retryAfter.at) return;
  const clerkToken = await state.getClerkToken();
  if (!clerkToken) return;
  let issued: IssuedApiToken;
  try {
    issued = await issueSiriToken(clerkToken);
  } catch (error) {
    retryAfter = { userId: state.userId, at: now + SIRI_TOKEN_RETRY_AFTER_MS };
    throw error;
  }
  const next: StoredSiriToken = { ...issued, userId: state.userId };
  try {
    await SecureStore.setItemAsync(SIRI_TOKEN_KEY, JSON.stringify(next), STORE_OPTIONS);
  } catch (error) {
    retryAfter = { userId: state.userId, at: now + SIRI_TOKEN_RETRY_AFTER_MS };
    await revokeQuietly(issued, now);
    throw error;
  }
  retryAfter = null;
  if (stored) await revokeQuietly(stored, now);
}

export function syncSiriToken(state: SiriTokenState, now: () => number = Date.now): Promise<void> {
  return siriTokenSyncs(() => sync(state, now())).catch((error: unknown) => {
    console.warn('[siri-token] could not update the Siri token', error);
  });
}

export function resetSiriTokenForTests(): void {
  siriTokenSyncs = createWriteChain();
  retryAfter = null;
}
