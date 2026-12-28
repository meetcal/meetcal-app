import * as Effect from 'effect/Effect';
import type { MutableRefObject } from 'react';

import { useRetryOnReconnect } from '@/hooks/useRetryOnReconnect';

export function useReconnectReplay(
  clerkUserId: string | undefined,
  pendingWriteCountRef: MutableRefObject<number>,
  reconnected: (hasPendingWrites: boolean) => Effect.Effect<void>,
): void {
  useRetryOnReconnect(Boolean(clerkUserId), () => {
    Effect.runFork(reconnected(pendingWriteCountRef.current > 0));
  });
}
