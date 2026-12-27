import { useUser } from "@clerk/expo";
import * as Effect from "effect/Effect";
import { useEffect, useState } from "react";
import { AppState } from "react-native";

import { useNetworkConfirmationEpoch } from "@/hooks/useRetryOnReconnect";
import { refreshAuthCacheForVerifiedUser } from "@/lib/authCache";
import { promised } from "@/lib/effects";
import { networkConfirmed } from "@/lib/networkUtils";

export function useVerifiedAuthCache(): void {
  const { isLoaded, user } = useUser();
  const userId = isLoaded ? user?.id : undefined;
  const [waiting, setWaiting] = useState(false);
  const onlineEpoch = useNetworkConfirmationEpoch(Boolean(userId) && waiting);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const connection = networkConfirmed.pipe(
      Effect.tap((online) => Effect.sync(() => {
        if (!cancelled) setWaiting(!online);
      })),
    );
    const refresh = () => refreshAuthCacheForVerifiedUser(userId, () => promised(connection), () => !cancelled);
    void refresh();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, [userId, onlineEpoch]);
}
