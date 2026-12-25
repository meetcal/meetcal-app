#!/usr/bin/env bash
cat > src/hooks/useStarredClubs.ts <<'TS'
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef, useState } from "react";

export const STARRED_CLUBS_KEY = "starredClubs";

export function parseStarredClubs(stored: string | null): string[] {
  if (!stored) return [];
  try {
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed)
      ? parsed.filter((club): club is string => typeof club === "string")
      : [];
  } catch {
    return [];
  }
}

export function useStarredClubs() {
  const [starredClubs, setStarredClubs] = useState<string[]>([]);
  const starredRef = useRef<string[]>([]);
  const toggledRef = useRef(false);

  useEffect(() => {
    let isCancelled = false;
    AsyncStorage.getItem(STARRED_CLUBS_KEY)
      .then((stored) => {
        if (isCancelled || toggledRef.current || !stored) return;
        const parsed = parseStarredClubs(stored);
        starredRef.current = parsed;
        setStarredClubs(parsed);
      })
      .catch((error) => {
        console.error("Error loading starred clubs:", error);
      });
    return () => {
      isCancelled = true;
    };
  }, []);

  const toggleStarredClub = useCallback((club: string): string[] => {
    toggledRef.current = true;
    const current = starredRef.current;
    const next = current.includes(club)
      ? current.filter((c) => c !== club)
      : [...current, club];
    starredRef.current = next;
    setStarredClubs(next);
    AsyncStorage.setItem(STARRED_CLUBS_KEY, JSON.stringify(next)).catch((error) => {
      console.error("Error saving starred clubs:", error);
    });
    return next;
  }, []);

  return { starredClubs, toggleStarredClub };
}
TS
echo "Starred clubs are stored on the phone and loaded when the Start List opens."
