import { useEffect, useState } from "react";

import { watchNetworkStatus } from "@/lib/networkUtils";

export type OfflineStatus = { isOffline: boolean; hasChecked: boolean };

const NOT_CHECKED_YET: OfflineStatus = { isOffline: false, hasChecked: false };

export function useIsOffline(): OfflineStatus {
  const [status, setStatus] = useState(NOT_CHECKED_YET);

  useEffect(
    () => watchNetworkStatus((isConnected) => setStatus({ isOffline: !isConnected, hasChecked: true })),
    [],
  );

  return status;
}
