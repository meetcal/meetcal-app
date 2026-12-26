import { newestSpellingByAthlete, normalizeName } from './names';
import type { SearchAnswer } from './nameSearch';
import type { ApiLiftingResult } from './results';

export const MAX_ATHLETE_CHOICES = 8;

type SeveralAthletes = { kind: 'ambiguous'; names: string[]; truncated: boolean };

export type SelectedAthlete = { kind: 'athlete'; name: string; rows: ApiLiftingResult[] } | SeveralAthletes | { kind: 'none' };

export type AthleteChoice = { kind: 'athlete'; name: string } | SeveralAthletes | { kind: 'none' };

export function selectAthlete({ matched_name, results, truncated }: SearchAnswer): SelectedAthlete {
  if (results.length === 0) return { kind: 'none' };
  if (matched_name !== null) return { kind: 'athlete', name: matched_name, rows: results };

  const athletes = newestSpellingByAthlete(results);
  const [only] = athletes;
  if (only === undefined) return { kind: 'none' };
  if (athletes.size === 1 && !truncated) {
    const [key, name] = only;
    return { kind: 'athlete', name, rows: results.filter((row) => normalizeName(row.name) === key) };
  }
  const names = [...athletes.values()].sort((a, b) => a.localeCompare(b)).slice(0, MAX_ATHLETE_CHOICES);
  return { kind: 'ambiguous', names, truncated: truncated || athletes.size > MAX_ATHLETE_CHOICES };
}

export function hasNamesakes(rows: readonly ApiLiftingResult[]): boolean {
  return rows.some((row) => row.lifter_id !== rows[0]?.lifter_id);
}

export function athleteChoice(search: SearchAnswer): AthleteChoice {
  const selected = selectAthlete(search);
  if (selected.kind !== 'athlete') return selected;
  if (hasNamesakes(selected.rows)) return { kind: 'ambiguous', names: [selected.name], truncated: search.truncated };
  return { kind: 'athlete', name: selected.name };
}
