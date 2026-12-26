import { useCallback, useRef, useState } from "react";
import { wrappedLabelYear } from "../../convex/lib/names";
import { showToast } from "@/lib/toast";
import { useIsOffline } from "@/hooks/useIsOffline";
import { useNameSearch } from "@/hooks/useNameSearch";
import { fetchWrapped } from "@/lib/api/wrapped-api";
import { toWrappedStats } from "@/lib/wrapped-stats";
import type { WrappedStats } from "@/types/wrapped";

export type WrappedYear = {
  athleteName: string;
  stats: WrappedStats;
  yearSearched: number;
};

const MAX_NAME_SUGGESTIONS = 8;

export function useWrappedSearch() {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedYear, setSelectedYear] = useState(() => new Date().getFullYear());
  const [loading, setLoading] = useState(false);
  const [wrapped, setWrapped] = useState<WrappedYear | null>(null);
  const { status, names, onQueryChange, cancelSearch } = useNameSearch({ limit: MAX_NAME_SUGGESTIONS });
  const [possibleNames, setPossibleNames] = useState<{ names: string[]; year: number } | null>(null);
  const { isOffline } = useIsOffline();
  const searchInFlightRef = useRef(false);
  const revision = useRef(0);
  const pickedYear = useRef<number | undefined>(undefined);

  const onSearchTextChange = useCallback((text: string) => {
    revision.current += 1;
    setSearchQuery(text);
    setPossibleNames(null);
    pickedYear.current = undefined;
    onQueryChange(text);
  }, [onQueryChange]);

  const selectSuggestion = useCallback((name: string) => {
    revision.current += 1;
    setSearchQuery(name);
    setPossibleNames(null);
    pickedYear.current = possibleNames?.year ?? selectedYear;
    cancelSearch();
  }, [cancelSearch, possibleNames, selectedYear]);

  const closeSuggestions = useCallback(() => {
    setPossibleNames(null);
    cancelSearch();
  }, [cancelSearch]);

  const searchAthlete = async () => {
    if (searchInFlightRef.current || isOffline) return;
    if (!searchQuery.trim()) {
      showToast({ type: "error", message: "Please enter an athlete name" });
      return;
    }

    searchInFlightRef.current = true;
    cancelSearch();
    setPossibleNames(null);
    setLoading(true);
    const submitted = revision.current;
    const year = selectedYear;
    try {
      const normalizedName = searchQuery.trim();
      const selected = pickedYear.current;
      const selection = await fetchWrapped(normalizedName, year, selected);
      if (submitted !== revision.current) return;

      if (selection.kind === "none") {
        showToast({
          type: "info",
          message: `No results found for ${searchQuery} in ${year}`,
        });
        return;
      }
      if (selection.kind === "narrow") {
        showToast({
          type: "info",
          message: `Too many athletes match ${normalizedName}. Type more of the name.`,
        });
        return;
      }
      if (selection.kind === "tooManyResults") {
        showToast({
          type: "error",
          message: `${selection.name} has more ${year} results than a Wrapped can hold.`,
        });
        return;
      }
      if (selection.kind === "ambiguous") {
        setPossibleNames({ names: selection.names, year: wrappedLabelYear(normalizedName, year, selected) });
        showToast({
          type: "info",
          message: selection.truncated
            ? `Many athletes match ${normalizedName}. Pick one, or type more of the name.`
            : `Several athletes match ${normalizedName}. Pick one.`,
        });
        return;
      }

      setWrapped({
        athleteName: selection.name,
        stats: toWrappedStats(selection.stats),
        yearSearched: year,
      });
    } catch (error) {
      if (submitted !== revision.current) return;
      console.error("Error in searchAthlete:", error);
      showToast({ type: "error", message: "An unexpected error occurred" });
    } finally {
      searchInFlightRef.current = false;
      setLoading(false);
    }
  };

  const closeWrapped = useCallback(() => setWrapped(null), []);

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
