import type { AthleteBests } from "@/data/types/athletes";
import { bestsKey, type BestsOwner } from "@/lib/athletes";

export const SESSION_ATHLETE_SORT_KEYS = ["entryTotal", "snatch", "cj", "total"] as const;
export const SESSION_ATHLETE_SORT_DIRECTIONS = ["asc", "desc"] as const;
export type SessionAthleteSortKey = (typeof SESSION_ATHLETE_SORT_KEYS)[number];
export type SessionAthleteSortDirection = (typeof SESSION_ATHLETE_SORT_DIRECTIONS)[number];

function sortValue(
  athlete: { entryTotal: number },
  bests: AthleteBests | undefined,
  key: SessionAthleteSortKey,
): number | null {
  if (key === "entryTotal") return athlete.entryTotal || 0;
  const value =
    key === "snatch" ? bests?.snatch_best : key === "cj" ? bests?.cj_best : bests?.total;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export function sortSessionAthletes<T extends BestsOwner & { entryTotal: number }>(
  athletes: readonly T[],
  bestsByAthlete: Readonly<Record<string, AthleteBests | undefined>>,
  key: SessionAthleteSortKey,
  direction: SessionAthleteSortDirection,
): T[] {
  const keyed = athletes.map((athlete) => ({
    athlete,
    value: sortValue(athlete, bestsByAthlete[bestsKey(athlete)], key),
  }));
  keyed.sort((a, b) => {
    if (a.value === b.value) return 0;
    if (a.value === null) return 1;
    if (b.value === null) return -1;
    return direction === "desc" ? b.value - a.value : a.value - b.value;
  });
  return keyed.map(({ athlete }) => athlete);
}
