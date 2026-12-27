import { useEffect, useReducer, useRef } from "react";

import { onNetworkConfirmed, onReconnect, type ReconnectOptions } from "@/lib/networkUtils";

export function useNetworkConfirmationEpoch(waiting: boolean): number {
  const [epoch, retry] = useReducer((previous: number) => previous + 1, 0);
  useEffect(() => (waiting ? onNetworkConfirmed(retry) : undefined), [waiting]);
  return epoch;
}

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
