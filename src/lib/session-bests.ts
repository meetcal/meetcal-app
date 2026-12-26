import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";

import { bestsLoaded, storedBestsFor, type BestsByAthlete } from "@/lib/athlete-bests";
import type { BestsOwner } from "@/lib/athletes";
import { viewAtom } from "@/lib/data/view-atom";
import { logged } from "@/lib/device-storage";
import { bugsAsFailures } from "@/lib/effects";
import { devInfo } from "@/lib/logger";

export type SessionKey = { meetId: string; sessionNumber: number; platform: string };

const NO_BESTS: BestsByAthlete = {};

export function sessionBests() {
  const view = viewAtom({ bests: NO_BESTS });
  const shown = (bests: BestsByAthlete) => Atom.set(view, { bests });

  const storedThenAsked = Effect.fnUntraced(function* (session: SessionKey, athletes: readonly BestsOwner[]) {
    const startedAt = performance.now();
    const timed = (step: string) =>
      Effect.sync(() =>
        devInfo(`[perf] ${step}`, { elapsedMs: Math.round(performance.now() - startedAt), ...session, athleteCount: athletes.length }),
      );
    yield* shown(yield* storedBestsFor(athletes));
    yield* timed("session bests cache ready");
    const addDownloaded = (downloaded: BestsByAthlete) => Atom.update(view, ({ bests }) => ({ bests: { ...bests, ...downloaded } }));
    yield* shown(yield* bestsLoaded(athletes, addDownloaded));
    yield* timed("session bests ready");
  });

  return {
    view,
    loaded: (session: SessionKey, athletes: readonly BestsOwner[]) =>
      athletes.length === 0
        ? shown(NO_BESTS)
        : storedThenAsked(session, athletes).pipe(
            bugsAsFailures,
            Effect.catch((failure) => logged("Error loading athlete bests:")(failure).pipe(Effect.andThen(shown(NO_BESTS)))),
          ),
  };
}
