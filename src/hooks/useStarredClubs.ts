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

export function mergePendingStars(
  stored: readonly string[],
  pending: ReadonlyMap<string, boolean>,
): string[] {
  let merged = [...stored];
  for (const [club, starred] of pending) {
    if (starred) {
      if (!merged.includes(club)) merged.push(club);
    } else {
      merged = merged.filter((c) => c !== club);
    }
  }
  return merged;
}

function persistStarredClubs(list: readonly string[]) {
  AsyncStorage.setItem(STARRED_CLUBS_KEY, JSON.stringify(list)).catch((error) => {
    console.error("Error saving starred clubs:", error);
  });
}

export function useStarredClubs() {
  const [starredClubs, setStarredClubs] = useState<string[]>([]);
  const starredRef = useRef<string[]>([]);
  const loadedRef = useRef(false);
  const pendingRef = useRef(new Map<string, boolean>());

  useEffect(() => {
    let isCancelled = false;
    const settle = (stored: string[]) => {
      loadedRef.current = true;
      const pending = pendingRef.current;
      pendingRef.current = new Map();
      const merged = mergePendingStars(stored, pending);
      starredRef.current = merged;
      if (pending.size > 0) persistStarredClubs(merged);
      if (!isCancelled) setStarredClubs(merged);
    };
    AsyncStorage.getItem(STARRED_CLUBS_KEY)
      .then((stored) => settle(parseStarredClubs(stored)))
      .catch((error) => {
        console.error("Error loading starred clubs:", error);
        settle([]);
      });
    return () => {
      isCancelled = true;
    };
  }, []);

  const toggleStarredClub = useCallback((club: string): string[] => {
    const current = starredRef.current;
    const starred = !current.includes(club);
    const next = starred ? [...current, club] : current.filter((c) => c !== club);
    starredRef.current = next;
    setStarredClubs(next);
    if (loadedRef.current) {
      persistStarredClubs(next);
    } else {
      pendingRef.current.delete(club);
      pendingRef.current.set(club, starred);
    }
    return next;
  }, []);

  return { starredClubs, toggleStarredClub };
}
