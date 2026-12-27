import * as Effect from 'effect/Effect';

import { logged } from '@/lib/device-storage';
import { showToast } from '@/lib/toast';

export const failureToasted = (logMessage: string, message: string, level?: 'error' | 'warn') => (failure: unknown) =>
  logged(logMessage, level)(failure).pipe(Effect.andThen(Effect.sync(() => showToast({ type: 'error', message }))));
