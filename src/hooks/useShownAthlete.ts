import {
  automaticSelection,
  type AthleteSelection,
  type LifterPick,
} from "@/lib/athlete-selection";
import { startListAthleteKey } from "@/lib/start-list-utils";
import { useCallback, useEffect, useState } from "react";

export const ATHLETE_FALLBACK_DELAY_MS = 300;

type KeyedAthlete = { memberId: string; name: string };

export function useShownAthlete<Athlete extends KeyedAthlete>({
  athletes,
  selection,
  onSelect,
  fallback = athletes[0] ?? null,
}: {
  athletes: readonly Athlete[];
  selection: AthleteSelection | null;
  onSelect: (selection: AthleteSelection) => void;
  fallback?: Athlete | null;
}): {
  athlete: Athlete | null;
  isAutomatic: boolean;
  lifterPick: LifterPick | null;
  onPickLifter: (pick: LifterPick | null) => void;
} {
  const selectedKey = selection?.key ?? null;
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
    const selectFallback = () => onSelect(automaticSelection(fallbackKey));
    if (!hasShownAnAthlete) {
      selectFallback();
      return;
    }
    const timer = setTimeout(selectFallback, ATHLETE_FALLBACK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [fallbackKey, hasShownAnAthlete, onSelect]);

  const athlete = athletes.length === 0 ? null : (listed ?? lastListed ?? fallback);
  const shownKey = athlete ? startListAthleteKey(athlete) : null;
  const onPickLifter = useCallback(
    (lifterPick: LifterPick | null) => {
      if (shownKey !== null) onSelect({ key: shownKey, isAutomatic: false, lifterPick });
    },
    [shownKey, onSelect],
  );
  const shownSelection = selectedKey === shownKey ? selection : null;
  return {
    athlete,
    isAutomatic: shownSelection?.isAutomatic ?? true,
    lifterPick: shownSelection?.lifterPick ?? null,
    onPickLifter,
  };
}
