import { useCallback, useEffect, useRef, useState } from "react";

import { useIsOffline } from "@/hooks/useIsOffline";
import { useRetryOnReconnect } from "@/hooks/useRetryOnReconnect";
import { searchAthletesByName } from "@/lib/database/queries";
import { isNetworkAvailable } from "@/lib/networkUtils";

export const NAME_SEARCH_MIN_LENGTH = 3;

export const NAME_SEARCH_DEBOUNCE_MS = 350;

type NameSearchStatus = "idle" | "too-short" | "loading" | "offline" | "failed" | "results";

type NameSearch = { status: NameSearchStatus; names: string[] };

const IDLE: NameSearch = { status: "idle", names: [] };

const statusOffline = (status: NameSearchStatus): NameSearchStatus =>
  status === "results" || status === "loading" ? status : "offline";

export function useNameSearch({
  limit,
  onAnswer,
}: {
  limit?: number;
  onAnswer?: (query: string, names: string[]) => void;
} = {}) {
  const [{ status, names }, setSearch] = useState(IDLE);
  const { isOffline } = useIsOffline();
  const versionRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queryRef = useRef("");
  const onAnswerRef = useRef(onAnswer);
  onAnswerRef.current = onAnswer;

  const supersede = useCallback(() => {
    versionRef.current += 1;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  useEffect(() => supersede, [supersede]);

  const cancelSearch = useCallback(() => {
    supersede();
    setSearch(IDLE);
  }, [supersede]);

  const requestNames = useCallback(
    async (query: string) => {
      const version = versionRef.current;
      const publish = (search: NameSearch): boolean => {
        const isCurrent = version === versionRef.current;
        if (isCurrent) setSearch(search);
        return isCurrent;
      };
      if (!(await isNetworkAvailable())) {
        publish({ status: "offline", names: [] });
        return;
      }
      if (version !== versionRef.current) return;
      try {
        const found = (await searchAthletesByName(query)).slice(0, limit);
        if (publish({ status: "results", names: found })) onAnswerRef.current?.(query, found);
      } catch {
        publish({ status: "failed", names: [] });
      }
    },
    [limit],
  );

  const onQueryChange = useCallback(
    (text: string) => {
      supersede();
      const query = text.trim();
      queryRef.current = query;
      if (query.length < NAME_SEARCH_MIN_LENGTH) {
        setSearch(query === "" ? IDLE : { status: "too-short", names: [] });
        return;
      }
      setSearch((shown) => ({ status: "loading", names: shown.names }));
      timerRef.current = setTimeout(() => void requestNames(query), NAME_SEARCH_DEBOUNCE_MS);
    },
    [requestNames, supersede],
  );

  useRetryOnReconnect(status === "offline" || status === "failed", () =>
    onQueryChange(queryRef.current),
  );

  return {
    status: isOffline ? statusOffline(status) : status,
    names,
    onQueryChange,
    cancelSearch,
  };
}
