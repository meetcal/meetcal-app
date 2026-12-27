import * as Effect from 'effect/Effect';
import * as AtomRef from 'effect/reactivity/AtomRef';
import type { AuthCacheData } from '@/lib/authCache';
import { storage } from '@/lib/device-storage';

export function mockedAuthHint(initial: AuthCacheData | null = null) {
  const getCachedAuthState = jest.fn(async () => initial);
  const authHintForDisplay = (previous: AuthCacheData | null) =>
    storage(getCachedAuthState).pipe(
      Effect.map((hint) => ({ hint: hint && { ...hint, timestamp: hint.timestamp ?? Date.now() }, readOnly: false })),
      Effect.catch(() => Effect.succeed({ hint: previous, readOnly: true })),
    );
  return {
    getCachedAuthState,
    authHintForDisplay,
    authSignedOut: AtomRef.make(false),
    latestAuthHint: AtomRef.make(undefined),
    verifiedAuthCached: () => Effect.void,
  };
}
