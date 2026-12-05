import { useEffect, useRef } from "react";

import { reconnectRefetchDelayMs } from "@/lib/data/mutable-resource";
import { subscribeToNetworkChanges } from "@/lib/networkUtils";

export function useRetryOnReconnect(active: boolean, retry: () => void): void {
  const retryRef = useRef(retry);
  retryRef.current = retry;

  useEffect(() => {
    if (!active) return;
    let wasConnected: boolean | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeToNetworkChanges((isConnected) => {
      const previous = wasConnected;
      wasConnected = isConnected;
      if (!isConnected || previous !== false || timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        retryRef.current();
      }, reconnectRefetchDelayMs());
    });
    return () => {
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
    };
  }, [active]);
}
