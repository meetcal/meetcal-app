import { promised } from "@/lib/effects";
import { useUser } from "@clerk/expo";
import { useEffect } from "react";
import { AppState } from "react-native";

import { refreshAuthCacheForVerifiedUser } from "@/lib/authCache";
import { networkAvailable } from "@/lib/networkUtils";

export function useVerifiedAuthCache(): void {
  const { isLoaded, user } = useUser();
  const userId = isLoaded ? user?.id : undefined;

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const refresh = () => refreshAuthCacheForVerifiedUser(userId, () => promised(networkAvailable), () => !cancelled);
    void refresh();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, [userId]);
}
