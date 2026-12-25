import { useIsOffline } from "@/hooks/useIsOffline";
import { loadFailureCopy, type LoadFailureCopy } from "@/lib/load-failure";

export function useLoadFailure(subject: string, error: string | null): LoadFailureCopy | null {
  const { isOffline } = useIsOffline();
  return error === null ? null : loadFailureCopy(subject, isOffline);
}
