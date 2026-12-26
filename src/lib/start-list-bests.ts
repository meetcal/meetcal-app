import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Atom from "effect/reactivity/Atom";
import * as Result from "effect/Result";

import type { LiftResult } from "@/data/types/athletes";
import { bestsLoaded, type BestsByName } from "@/lib/athlete-bests";
import { uniqueAthleteNames } from "@/lib/athletes";
import { viewAtom } from "@/lib/data/view-atom";
import { logged } from "@/lib/device-storage";

export const YEAR_BESTS_PREFETCH_NAME_CAP = 80;

export const YEAR_BESTS_PREFETCH_DELAY_MS = 500;

const firstNameStartsWithA = ({ name }: LiftResult) =>
  ((name || "").trim().split(/\s+/)[0] || "").toUpperCase().startsWith("A");

export function firstBestsPreloaded(athletes: readonly LiftResult[]) {
  const names = athletes.filter(firstNameStartsWithA).map(({ name }) => name);
  if (names.length === 0) return Effect.void;
  return Effect.sleep(YEAR_BESTS_PREFETCH_DELAY_MS).pipe(
    Effect.andThen(bestsLoaded(names.slice(0, YEAR_BESTS_PREFETCH_NAME_CAP))),
    Effect.ignore,
  );
}

type SortResult = { rows: ReadonlySet<LiftResult>; bests: BestsByName };
type LoadedSort = SortResult & { selection: readonly LiftResult[] };
type SortLookup = {
  rows: ReadonlySet<LiftResult>;
  result: Fiber.Fiber<BestsByName, Effect.Error<ReturnType<typeof bestsLoaded>>>;
};

function hasAllBests(result: SortResult, athletes: readonly LiftResult[]) {
  return athletes.every(
    (athlete) => result.rows.has(athlete) && Object.hasOwn(result.bests, athlete.name),
  );
}

export function bestsForSelection(loaded: LoadedSort | null, athletes: readonly LiftResult[]): BestsByName | null {
  if (!loaded) return null;
  return loaded.selection === athletes || hasAllBests(loaded, athletes) ? loaded.bests : null;
}

function sharedBests(rows: ReadonlySet<LiftResult>, previous: readonly SortResult[]): BestsByName {
  const shared: BestsByName = {};
  for (const source of previous) {
    for (const athlete of source.rows) {
      const bests = source.bests[athlete.name];
      if (rows.has(athlete) && bests) shared[athlete.name] = bests;
    }
  }
  return shared;
}

function missingBestsLoaded(names: readonly string[], shared: BestsByName) {
  const missing = names.filter((name) => !Object.hasOwn(shared, name));
  if (missing.length === names.length) return bestsLoaded(names);
  return bestsLoaded(missing).pipe(
    Effect.map((loaded) => ({ ...shared, ...loaded })),
    Effect.catch(() => Effect.succeed(shared)),
  );
}

export function startListBests() {
  const view = viewAtom<{ loaded: LoadedSort | null }>({ loaded: null });
  const running = new Set<SortLookup>();

  const lookupStarted = Effect.fnUntraced(function* (athletes: readonly LiftResult[], previous: readonly SortResult[]) {
    const rows = new Set(athletes);
    const result = yield* missingBestsLoaded(uniqueAthleteNames(athletes), sharedBests(rows, previous)).pipe(
      Effect.forkDetach({ startImmediately: true }),
    );
    const lookup: SortLookup = { rows, result };
    running.add(lookup);
    result.addObserver(() => running.delete(lookup));
    return lookup;
  });

  const joinedOrAsked = Effect.fnUntraced(function* (athletes: readonly LiftResult[]) {
    const { loaded } = yield* Atom.get(view);
    const previous: SortResult[] = loaded ? [loaded] : [];
    for (const { rows, result } of Array.from(running)) {
      if (!athletes.some((athlete) => rows.has(athlete))) continue;
      const answer = yield* Effect.result(Fiber.join(result));
      if (Result.isFailure(answer)) {
        if (athletes.every((athlete) => rows.has(athlete))) return yield* Effect.fail(answer.failure);
        continue;
      }
      const joined = { rows, bests: answer.success };
      if (hasAllBests(joined, athletes)) return joined;
      previous.push(joined);
    }
    const { rows, result } = yield* lookupStarted(athletes, previous);
    return { rows, bests: yield* Fiber.join(result) };
  });

  return {
    view,
    cleared: Atom.set(view, { loaded: null }),
    loaded: (athletes: readonly LiftResult[]) =>
      joinedOrAsked(athletes).pipe(
        Effect.flatMap((found) => Atom.set(view, { loaded: { ...found, selection: athletes } })),
        Effect.catch(logged("StartList: Failed to load athlete bests", "warn")),
      ),
  };
}
