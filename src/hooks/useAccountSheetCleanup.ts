import { useCallback, useRef } from "react";
import { clearLocalUserData } from "@/lib/account-deletion";

export function useAccountSheetCleanup() {
  const accountUserId = useRef<string | null>(null);
  const opened = useCallback((userId: string | null | undefined) => {
    accountUserId.current = userId ?? null;
  }, []);
  const signedOut = useCallback(async () => {
    const userId = accountUserId.current;
    accountUserId.current = null;
    if (!userId) return;
    await clearLocalUserData(userId).catch((error) => console.error("Error clearing the deleted account's data:", error));
  }, []);
  return { opened, signedOut };
}
