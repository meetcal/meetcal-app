import * as Effect from "effect/Effect";
import { useCallback, useMemo, useRef } from "react";

import { localUserDataCleared } from "@/lib/account-deletion";
import { logged } from "@/lib/device-storage";
import { bugsAsFailures } from "@/lib/effects";

export function useAccountSheetCleanup() {
  const accountUserId = useRef<string | null>(null);
  const opened = useCallback((userId: string | null | undefined) => {
    accountUserId.current = userId ?? null;
  }, []);
  const signedOut = useMemo(() => Effect.suspend(() => {
    const userId = accountUserId.current;
    accountUserId.current = null;
    if (!userId) return Effect.void;
    return localUserDataCleared(userId).pipe(
      bugsAsFailures,
      Effect.catch(logged("Error clearing the deleted account's data:")),
    );
  }), []);
  return { opened, signedOut };
}
