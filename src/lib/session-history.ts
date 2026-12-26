import { normalizeAthleteName, type RosterMembers } from '@/lib/athletes';
import type { AthleteMeetResult } from '@/data/types/athletes';

export type HistoryFetch = (names: string[]) => Promise<AthleteMeetResult[]>;

export type EarlyHistory = {
  names: ReadonlySet<string>;
  members?: RosterMembers;
  results: Promise<AthleteMeetResult[] | null>;
};

function foldedNames(names: readonly string[]): string[] {
  return Array.from(new Set(names.map(normalizeAthleteName).filter((name) => name.length > 0)));
}

export function startEarlyHistory(names: readonly string[], fetch: HistoryFetch, members?: RosterMembers): EarlyHistory | null {
  const named = names.filter((name) => name.trim().length > 0);
  if (named.length === 0) return null;
  return {
    names: new Set(foldedNames(named)),
    members,
    results: fetch(Array.from(new Set(named))).catch(() => null),
  };
}

export async function historyForNames(
  names: readonly string[],
  early: EarlyHistory | null,
  fetch: HistoryFetch,
  members?: RosterMembers,
): Promise<AthleteMeetResult[]> {
  const wanted = new Set(foldedNames(names));
  const earlyResults = early ? await early.results : null;
  if (!early || earlyResults === null) return fetch(names.filter((name) => wanted.has(normalizeAthleteName(name))));
  const reusable = new Set<string>();
  for (const name of wanted) {
    if (!early.names.has(name)) continue;
    const cached = early.members?.get(name);
    const fresh = members?.get(name);
    if (fresh?.size !== cached?.size || (fresh && [...fresh].some((id) => !cached?.has(id)))) continue;
    reusable.add(name);
  }
  const missing = Array.from(new Set(names.filter((name) => {
    const folded = normalizeAthleteName(name);
    return folded.length > 0 && !reusable.has(folded);
  })));
  const covered = earlyResults.filter((row) => reusable.has(normalizeAthleteName(row.name)));
  if (missing.length === 0) return covered;
  return [...covered, ...(await fetch(missing))];
}
