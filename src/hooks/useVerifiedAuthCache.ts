import { useUser } from "@clerk/expo";
import * as Effect from "effect/Effect";
import { useEffect, useState } from "react";
import { AppState } from "react-native";

import { useNetworkConfirmationEpoch } from "@/hooks/useRetryOnReconnect";
import { signOutRetried, verifiedAuthCached } from "@/lib/authCache";
import { bugsReported } from "@/lib/effects";
import { networkConfirmed } from "@/lib/networkUtils";

export function useVerifiedAuthCache(): void {
  const { isLoaded, user } = useUser();
  const userId = isLoaded ? user?.id : undefined;
  const [waiting, setWaiting] = useState(false);
  const onlineEpoch = useNetworkConfirmationEpoch(Boolean(userId) && waiting);

  useEffect(() => {
    let cancelled = false;
    const connection = networkConfirmed.pipe(
      Effect.tap((online) => Effect.sync(() => {
        if (!cancelled) setWaiting(!online);
      })),
    );
    const refresh = (userId ? verifiedAuthCached(userId, connection, () => !cancelled) : signOutRetried).pipe(
      bugsReported("Error refreshing the cached sign-in:"),
    );
    let running = Effect.runFork(refresh);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      running.interruptUnsafe();
      running = Effect.runFork(refresh);
    });
    return () => {
      cancelled = true;
      running.interruptUnsafe();
      subscription.remove();
    };
  }, [userId, onlineEpoch]);
}
