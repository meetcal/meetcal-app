import type { MutableRefObject } from 'react';
import { useRetryOnReconnect } from '@/hooks/useRetryOnReconnect';

export function useReconnectReplay(
  clerkUserId: string | undefined,
  pendingWriteCountRef: MutableRefObject<number>,
  onReconnect: (hasPendingWrites: boolean) => Promise<unknown>,
): void {
  useRetryOnReconnect(Boolean(clerkUserId), () => {
    void onReconnect(pendingWriteCountRef.current > 0).catch((error: unknown) => {
      console.error('Saved sessions: reconnect refresh failed', error);
    });
  });
}
