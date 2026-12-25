import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef, useState } from "react";

import { showToast } from "@/components/ui/Toast";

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

async function readStoredStars(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(STARRED_CLUBS_KEY);
  } catch (error) {
    console.error("Error loading starred clubs, trying once more:", error);
    return AsyncStorage.getItem(STARRED_CLUBS_KEY);
  }
}

export function useStarredClubs() {
  const [starredClubs, setStarredClubs] = useState<string[]>([]);
  const starredRef = useRef<string[]>([]);
  const loadedRef = useRef(false);
  const loadingRef = useRef(false);
  const mountedRef = useRef(false);
  const pendingRef = useRef(new Map<string, boolean>());

  const load = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    try {
      const stored = parseStarredClubs(await readStoredStars());
      loadedRef.current = true;
      const pending = pendingRef.current;
      pendingRef.current = new Map();
      const merged = mergePendingStars(stored, pending);
      starredRef.current = merged;
      if (pending.size > 0) persistStarredClubs(merged);
      if (mountedRef.current) setStarredClubs(merged);
    } catch (error) {
      console.error("Error loading starred clubs:", error);
      if (pendingRef.current.size === 0) return;
      pendingRef.current = new Map();
      starredRef.current = [];
      if (mountedRef.current) setStarredClubs([]);
      showToast({ type: "error", message: "Couldn't save your starred clubs. Please try again." });
    } finally {
      loadingRef.current = false;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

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
      void load();
    }
    return next;
  }, [load]);

  return { starredClubs, toggleStarredClub };
}
