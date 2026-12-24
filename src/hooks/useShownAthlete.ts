import { startListAthleteKey } from "@/lib/start-list-utils";
import { useEffect, useState } from "react";

export const ATHLETE_FALLBACK_DELAY_MS = 300;

type KeyedAthlete = { memberId: string; name: string };

export function useShownAthlete<Athlete extends KeyedAthlete>({
  athletes,
  selectedKey,
  onSelect,
  fallback = athletes[0] ?? null,
}: {
  athletes: readonly Athlete[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  fallback?: Athlete | null;
}): { athlete: Athlete | null; isAutomatic: boolean } {
  const listed =
    selectedKey === null
      ? undefined
      : athletes.find((athlete) => startListAthleteKey(athlete) === selectedKey);
  const [automaticKey, setAutomaticKey] = useState<string | null>(null);
  const [lastListed, setLastListed] = useState<Athlete | null>(null);
  if (listed && listed !== lastListed) setLastListed(listed);

  const fallbackKey = !listed && fallback ? startListAthleteKey(fallback) : null;
  const hasShownAnAthlete = lastListed !== null;
  useEffect(() => {
    if (fallbackKey === null) return;
    const selectFallback = () => {
      setAutomaticKey(fallbackKey);
      onSelect(fallbackKey);
    };
    if (!hasShownAnAthlete) {
      selectFallback();
      return;
    }
    const timer = setTimeout(selectFallback, ATHLETE_FALLBACK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [fallbackKey, hasShownAnAthlete, onSelect]);

  if (athletes.length === 0) return { athlete: null, isAutomatic: true };
  return {
    athlete: listed ?? lastListed ?? fallback,
    isAutomatic: selectedKey === null || selectedKey === automaticKey,
  };
}
