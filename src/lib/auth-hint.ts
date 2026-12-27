import type { AuthCacheData } from '@/lib/authCache';

const CACHE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = CACHE_EXPIRY_MS;

export function hintRemainingMs(timestamp: number) {
  const age = Date.now() - timestamp;
  return age >= -MAX_CLOCK_SKEW_MS && age <= CACHE_EXPIRY_MS ? Math.floor(CACHE_EXPIRY_MS - age) + 1 : 0;
}

export function signedInHintId(hint: Pick<AuthCacheData, 'isSignedIn' | 'userId'> | null) {
  return hint?.isSignedIn && hint.userId ? hint.userId : null;
}
