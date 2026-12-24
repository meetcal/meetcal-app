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
}): Athlete | null {
  const listed =
    selectedKey === null
      ? undefined
      : athletes.find((athlete) => startListAthleteKey(athlete) === selectedKey);
  const [lastListed, setLastListed] = useState<Athlete | null>(null);
  if (listed && listed !== lastListed) setLastListed(listed);

  const fallbackKey = !listed && fallback ? startListAthleteKey(fallback) : null;
  const hasShownAnAthlete = lastListed !== null;
  useEffect(() => {
    if (fallbackKey === null) return;
    if (!hasShownAnAthlete) {
      onSelect(fallbackKey);
      return;
    }
    const timer = setTimeout(() => onSelect(fallbackKey), ATHLETE_FALLBACK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [fallbackKey, hasShownAnAthlete, onSelect]);

  if (athletes.length === 0) return null;
  return listed ?? lastListed ?? fallback;
}
