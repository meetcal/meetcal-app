import * as Effect from 'effect/Effect';

import { accessPass } from '@/lib/api/premium-queries';
import { setAccessPassSource } from '@/test-support/promised-pass';

export const SUBSCRIBER_PASS = 'subscriber-pass';

export function subscribeTestUser(): void {
  setAccessPassSource(async () => ({ pass: SUBSCRIBER_PASS, rotatesAt: Date.now() + 24 * 60 * 60 * 1000 }));
}

export function passForRead(...asked: Parameters<typeof accessPass>): Promise<string | undefined> {
  return Effect.runPromise(accessPass(...asked).pipe(Effect.catch(() => Effect.succeed(undefined))));
}
