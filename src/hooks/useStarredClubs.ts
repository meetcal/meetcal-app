import * as Effect from "effect/Effect";
import { useCallback, useEffect, useRef, useState } from "react";

import { logged, storedText, storeJson } from "@/lib/device-storage";
import { bugsAsFailures } from "@/lib/effects";
import { showToast } from "@/lib/toast";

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
  Effect.runFork(storeJson(STARRED_CLUBS_KEY, list).pipe(Effect.catch(logged("Error saving starred clubs:"))));
}

const storedStars = storedText(STARRED_CLUBS_KEY).pipe(
  Effect.catch((failure) =>
    logged("Error loading starred clubs, trying once more:")(failure).pipe(
      Effect.andThen(storedText(STARRED_CLUBS_KEY)),
    ),
  ),
  Effect.map(parseStarredClubs),
);

export function useStarredClubs() {
  const [starredClubs, setStarredClubs] = useState<string[]>([]);
  const starredRef = useRef<string[]>([]);
  const loadedRef = useRef(false);
  const loadingRef = useRef(false);
  const pendingRef = useRef(new Map<string, boolean>());

  const load = useCallback(() => {
    if (loadingRef.current) return;
    loadingRef.current = true;

    const takePending = () => {
      const pending = pendingRef.current;
      pendingRef.current = new Map();
      return pending;
    };
    const show = (clubs: string[]) => {
      starredRef.current = clubs;
      setStarredClubs(clubs);
    };

    Effect.runFork(
      storedStars.pipe(
        Effect.andThen((stored) =>
          Effect.sync(() => {
            loadedRef.current = true;
            const pending = takePending();
            const merged = mergePendingStars(stored, pending);
            if (pending.size > 0) persistStarredClubs(merged);
            show(merged);
          }),
        ),
        bugsAsFailures,
        Effect.catch((failure) =>
          logged("Error loading starred clubs:")(failure).pipe(
            Effect.andThen(
              Effect.sync(() => {
                if (takePending().size === 0) return;
                show([]);
                showToast({ type: "error", message: "Couldn't save your starred clubs. Please try again." });
              }),
            ),
          ),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            loadingRef.current = false;
          }),
        ),
      ),
    );
  }, []);

  useEffect(load, [load]);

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
      load();
    }
    return next;
  }, [load]);

  return { starredClubs, toggleStarredClub };
}
