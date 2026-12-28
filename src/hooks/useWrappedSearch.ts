import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import * as Effect from "effect/Effect";
import { useCallback, useEffect, useRef, useState } from "react";

import { useIsOffline } from "@/hooks/useIsOffline";
import { useLatestRun } from "@/hooks/useLatestRun";
import { useNameSearch } from "@/hooks/useNameSearch";
import { showToast } from "@/lib/toast";
import { MAX_NAME_SUGGESTIONS, wrappedSearch } from "@/lib/wrapped-search";

export function useWrappedSearch() {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedYear, setSelectedYear] = useState(() => new Date().getFullYear());
  const [search] = useState(wrappedSearch);
  const { loading, possibleNames, wrapped } = useAtomValue(search.view);
  const change = useAtomSet(search.view);
  const { run, stop } = useLatestRun();
  const { status, names, onQueryChange, cancelSearch } = useNameSearch({ limit: MAX_NAME_SUGGESTIONS });
  const { isOffline } = useIsOffline();
  const searchInFlightRef = useRef(false);
  const pickedYear = useRef<number | undefined>(undefined);

  useEffect(() => stop, [stop]);

  const forgetPossibleNames = useCallback(() => change((shown) => ({ ...shown, possibleNames: null })), [change]);

  const dropSearch = useCallback(() => {
    stop();
    change((shown) => ({ ...shown, loading: false, possibleNames: null }));
  }, [change, stop]);

  const onSearchTextChange = useCallback((text: string) => {
    setSearchQuery(text);
    dropSearch();
    pickedYear.current = undefined;
    onQueryChange(text);
  }, [dropSearch, onQueryChange]);

  const selectSuggestion = useCallback((name: string) => {
    setSearchQuery(name);
    dropSearch();
    pickedYear.current = possibleNames?.year ?? selectedYear;
    cancelSearch();
  }, [cancelSearch, dropSearch, possibleNames, selectedYear]);

  const closeSuggestions = useCallback(() => {
    forgetPossibleNames();
    cancelSearch();
  }, [cancelSearch, forgetPossibleNames]);

  const searchAthlete = () => {
    if (searchInFlightRef.current || isOffline) return;
    if (!searchQuery.trim()) {
      showToast({ type: "error", message: "Please enter an athlete name" });
      return;
    }

    searchInFlightRef.current = true;
    cancelSearch();
    const searchEnded = Effect.sync(() => {
      searchInFlightRef.current = false;
    });
    run(
      search
        .searched({ typed: searchQuery, year: selectedYear, pickedYear: pickedYear.current })
        .pipe(Effect.ensuring(searchEnded)),
    );
  };

  const closeWrapped = useCallback(() => change((shown) => ({ ...shown, wrapped: null })), [change]);

  return {
    searchQuery,
    onSearchTextChange,
    selectedYear,
    setSelectedYear,
    loading,
    isOffline,
    suggestions: possibleNames?.names ?? names,
    loadingSuggestions: status === "loading",
    didYouMean: possibleNames !== null,
    selectSuggestion,
    closeSuggestions,
    searchAthlete,
    wrapped,
    closeWrapped,
  };
}

export type WrappedSearch = ReturnType<typeof useWrappedSearch>;
