import * as Effect from 'effect/Effect';

import { logged } from '@/lib/device-storage';
import { showToast } from '@/lib/toast';

export const failureToasted = (logMessage: string, message: string) => (failure: unknown) =>
  logged(logMessage)(failure).pipe(Effect.andThen(Effect.sync(() => showToast({ type: 'error', message }))));
