import { useEffect, useRef } from "react";

import { onReconnect, type ReconnectOptions } from "@/lib/networkUtils";

export function useRetryOnReconnect(
  active: boolean,
  retry: () => void,
  { jitter = true }: ReconnectOptions = {},
): void {
  const retryRef = useRef(retry);
  retryRef.current = retry;

  useEffect(() => {
    if (!active) return;
    return onReconnect(() => retryRef.current(), { jitter });
  }, [active, jitter]);
}
