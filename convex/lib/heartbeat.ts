import * as Effect from 'effect/Effect';

import { attempting } from './effects';

export const HEARTBEAT_TIMEOUT_MS = 10_000;

const refused = (reason: string) =>
  Effect.sync(() => {
    console.error(`heartbeat ping failed${reason}`);
    return false;
  });

export function pingHeartbeat(url: string | undefined, fetchImpl: typeof fetch = fetch): Effect.Effect<boolean> {
  if (!url) return Effect.succeed(false);
  return attempting(() => fetchImpl(url, { signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS) })).pipe(
    Effect.matchEffect({
      onSuccess: (response) => (response.ok ? Effect.succeed(true) : refused(` with ${response.status}`)),
      onFailure: (error) => refused(`: ${error.message}`),
    }),
  );
}
