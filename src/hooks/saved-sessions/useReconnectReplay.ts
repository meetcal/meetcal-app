import { useEffect, useRef, type MutableRefObject } from 'react';
import { reconnectRefetchDelayMs } from '@/lib/data/mutable-resource';
import { subscribeToNetworkChanges } from '@/lib/networkUtils';

export function useReconnectReplay(
  clerkUserId: string | undefined,
  pendingWriteCountRef: MutableRefObject<number>,
  onReconnect: (hasPendingWrites: boolean) => Promise<unknown>,
): void {
  const onReconnectRef = useRef(onReconnect);
  onReconnectRef.current = onReconnect;
  useEffect(() => {
    if (!clerkUserId) return;
    let lastConnected: boolean | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeToNetworkChanges((isConnected) => {
      const previous = lastConnected;
      lastConnected = isConnected;
      if (!isConnected || previous !== false || timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        void onReconnectRef.current(pendingWriteCountRef.current > 0).catch((error: unknown) => {
          console.error('Saved sessions: reconnect refresh failed', error);
        });
      }, reconnectRefetchDelayMs());
    });
    return () => {
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
    };
  }, [clerkUserId, pendingWriteCountRef]);
}
