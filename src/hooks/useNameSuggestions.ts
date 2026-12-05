import { useCallback, useEffect, useRef, useState } from "react";

import { nameMatchesSearchWords, searchWords } from "@/lib/name-search";

const MIN_SUGGESTION_QUERY_LENGTH = 4;

export const SUGGESTION_DEBOUNCE_MS = 350;

export const MAX_NAME_SUGGESTIONS = 8;

export function filterNameSuggestions(names: readonly string[], query: string): string[] {
  const words = searchWords(query);
  return names
    .filter((name) => nameMatchesSearchWords(name, words))
    .slice(0, MAX_NAME_SUGGESTIONS);
}

export function useNameSuggestions(fetchNames: (query: string) => Promise<string[]>) {
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const versionRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const supersede = useCallback(() => {
    versionRef.current += 1;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => supersede, [supersede]);

  const dismissSuggestions = useCallback(() => {
    supersede();
    setSuggestions([]);
    setLoadingSuggestions(false);
  }, [supersede]);

  const presentSuggestions = useCallback(
    (names: readonly string[]) => {
      supersede();
      setSuggestions(names.slice(0, MAX_NAME_SUGGESTIONS));
      setLoadingSuggestions(false);
    },
    [supersede],
  );

  const onQueryChange = useCallback(
    (text: string) => {
      supersede();
      const query = text.trim();
      if (query.length < MIN_SUGGESTION_QUERY_LENGTH) {
        setSuggestions([]);
        setLoadingSuggestions(false);
        return;
      }
      const version = versionRef.current;
      const fetchSuggestions = async () => {
        timerRef.current = null;
        setLoadingSuggestions(true);
        try {
          const names = await fetchNames(query);
          if (version !== versionRef.current) return;
          setSuggestions(filterNameSuggestions(names, query));
        } catch {
          if (version !== versionRef.current) return;
          setSuggestions([]);
        } finally {
          if (version === versionRef.current) setLoadingSuggestions(false);
        }
      };
      timerRef.current = setTimeout(() => void fetchSuggestions(), SUGGESTION_DEBOUNCE_MS);
    },
    [fetchNames, supersede],
  );

  return {
    suggestions,
    showSuggestions: suggestions.length > 0,
    loadingSuggestions,
    onQueryChange,
    dismissSuggestions,
    presentSuggestions,
  };
}
