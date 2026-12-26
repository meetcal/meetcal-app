import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';

import type { AthleteMeetResult } from '@/data/types/athletes';
import { normalizeAthleteName, type RosterMembers } from '@/lib/athletes';
import { bugsReported } from '@/lib/effects';

export type HistoryRead<E> = (names: string[]) => Effect.Effect<AthleteMeetResult[], E>;

export type EarlyHistory = {
  names: ReadonlySet<string>;
  members: RosterMembers;
  results: Fiber.Fiber<AthleteMeetResult[] | null>;
};

function foldedNames(names: readonly string[]): string[] {
  return Array.from(new Set(names.map(normalizeAthleteName).filter((name) => name.length > 0)));
}

function sameMembers(early: ReadonlySet<string> | undefined, fresh: ReadonlySet<string> | undefined): boolean {
  return early?.size === fresh?.size && [...(fresh ?? [])].every((id) => early?.has(id));
}

export const earlyHistoryStarted = Effect.fnUntraced(function* <E>(names: readonly string[], read: HistoryRead<E>, members: RosterMembers = new Map()) {
  const named = names.filter((name) => name.trim().length > 0);
  if (named.length === 0) return null;
  const results = yield* read(Array.from(new Set(named))).pipe(
    bugsReported('Asking early for the session history hit a bug'),
    Effect.catch(() => Effect.succeed(null)),
    Effect.forkChild({ startImmediately: true }),
  );
  return { names: new Set(foldedNames(named)), members, results } satisfies EarlyHistory;
});

export const historyForNames = Effect.fnUntraced(function* <E>(
  names: readonly string[],
  early: EarlyHistory | null,
  read: HistoryRead<E>,
  members: RosterMembers = new Map(),
) {
  const wanted = new Set(foldedNames(names));
  const earlyResults = early ? yield* Fiber.join(early.results) : null;
  if (!early || earlyResults === null) return yield* read(names.filter((name) => wanted.has(normalizeAthleteName(name))));
  const reusable = new Set([...wanted].filter((name) => early.names.has(name) && sameMembers(early.members.get(name), members.get(name))));
  const missing = Array.from(new Set(names.filter((name) => {
    const folded = normalizeAthleteName(name);
    return folded.length > 0 && !reusable.has(folded);
  })));
  const covered = earlyResults.filter((row) => reusable.has(normalizeAthleteName(row.name)));
  if (missing.length === 0) return covered;
  return [...covered, ...(yield* read(missing))];
});
