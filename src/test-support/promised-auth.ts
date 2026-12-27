import * as Effect from 'effect/Effect';
import { authCacheCleared, authHintForDisplay, authStateCached } from '@/lib/authCache';
import { promised } from '@/lib/effects';
import { promising } from '@/test-support/promising';

export const getCachedAuthState = () => promised(Effect.map(authHintForDisplay(null), ({ hint }) => hint));
export const cacheAuthState = promising(authStateCached);
export const clearAuthCache = () => promised(authCacheCleared);
