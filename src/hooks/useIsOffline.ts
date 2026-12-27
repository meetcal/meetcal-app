import { useAtom } from "@effect/atom-react/Hooks";
import { useEffect, useState } from "react";

import { viewAtom } from "@/lib/data/view-atom";
import { watchNetworkStatus } from "@/lib/networkUtils";

export type OfflineStatus = { isOffline: boolean; hasChecked: boolean };

const NOT_CHECKED_YET: OfflineStatus = { isOffline: false, hasChecked: false };

export function useIsOffline(): OfflineStatus {
  const [connection] = useState(() => viewAtom(NOT_CHECKED_YET));
  const [status, setStatus] = useAtom(connection);

  useEffect(
    () => watchNetworkStatus((isConnected) => setStatus({ isOffline: !isConnected, hasChecked: true })),
    [setStatus],
  );

  return status;
}
