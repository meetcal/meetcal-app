import { useEffect, useReducer, useRef } from "react";

import { onNetworkResolved, onReconnect, type ReconnectOptions } from "@/lib/networkUtils";

export function useNetworkConfirmationEpoch(waiting: boolean, previous: boolean | null = false): number {
  const [epoch, retry] = useReducer((previous: number) => previous + 1, 0);
  useEffect(() => (waiting ? onNetworkResolved(retry, previous) : undefined), [waiting, previous]);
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
