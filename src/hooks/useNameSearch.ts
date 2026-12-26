import { useAtomValue } from "@effect/atom-react/Hooks";
import { useCallback, useEffect, useRef, useState } from "react";

import { useIsOffline } from "@/hooks/useIsOffline";
import { useLatestRun } from "@/hooks/useLatestRun";
import { useRetryOnReconnect } from "@/hooks/useRetryOnReconnect";
import { nameSearch, type NameSearchStatus } from "@/lib/athlete-name-search";

const statusOffline = (status: NameSearchStatus): NameSearchStatus =>
  status === "failed" ? "offline" : status;

export function useNameSearch({
  limit,
  onAnswer,
}: {
  limit?: number;
  onAnswer?: (query: string, names: string[]) => void;
} = {}) {
  const [search] = useState(nameSearch);
  const { status, names } = useAtomValue(search.view);
  const { isOffline } = useIsOffline();
  const { run, stop } = useLatestRun();
  const queryRef = useRef("");
  const onAnswerRef = useRef(onAnswer);
  onAnswerRef.current = onAnswer;

  useEffect(() => stop, [stop]);

  const cancelSearch = useCallback(() => void run(search.cancelled), [run, search]);

  const onQueryChange = useCallback(
    (text: string) => {
      queryRef.current = text.trim();
      void run(search.asked(queryRef.current, { limit, onAnswer: (query, found) => onAnswerRef.current?.(query, found) }));
    },
    [run, search, limit],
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
