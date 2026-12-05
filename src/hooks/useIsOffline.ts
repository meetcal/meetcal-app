import { useEffect, useState } from "react";

import {
  isNetworkAvailable,
  subscribeToNetworkChanges,
} from "@/lib/networkUtils";

export function useIsOffline(): [boolean, (isOffline: boolean) => void] {
  const [isOffline, setIsOffline] = useState(false);

  useEffect(() => {
    let mounted = true;
    let receivedNetworkEvent = false;

    isNetworkAvailable()
      .then((hasNetwork) => {
        if (mounted && !receivedNetworkEvent) setIsOffline(!hasNetwork);
      })
      .catch(() => {
        if (mounted && !receivedNetworkEvent) setIsOffline(false);
      });

    const unsubscribe = subscribeToNetworkChanges((isConnected) => {
      receivedNetworkEvent = true;
      if (mounted) setIsOffline(!isConnected);
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  return [isOffline, setIsOffline];
}
