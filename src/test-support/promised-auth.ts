import * as Effect from 'effect/Effect';
import { authHintForDisplay } from '@/lib/authCache';
import { promised } from '@/lib/effects';

export const getCachedAuthState = () => promised(Effect.map(authHintForDisplay(null), ({ hint }) => hint));
