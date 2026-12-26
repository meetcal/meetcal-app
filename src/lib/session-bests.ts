import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";

import { bestsLoaded, storedBestsFor, type BestsByName } from "@/lib/athlete-bests";
import { viewAtom } from "@/lib/data/view-atom";
import { logged } from "@/lib/device-storage";
import { bugsAsFailures } from "@/lib/effects";
import { devInfo } from "@/lib/logger";

export type SessionKey = { meetId: string; sessionNumber: number; platform: string };

const NO_BESTS: BestsByName = {};

export function sessionBests() {
  const view = viewAtom({ bests: NO_BESTS });
  const shown = (bests: BestsByName) => Atom.set(view, { bests });

  const storedThenAsked = Effect.fnUntraced(function* (session: SessionKey, names: readonly string[]) {
    const startedAt = performance.now();
    const timed = (step: string) =>
      Effect.sync(() =>
        devInfo(`[perf] ${step}`, { elapsedMs: Math.round(performance.now() - startedAt), ...session, athleteCount: names.length }),
      );
    yield* shown(yield* storedBestsFor(names));
    yield* timed("session bests cache ready");
    const addDownloaded = (downloaded: BestsByName) => Atom.update(view, ({ bests }) => ({ bests: { ...bests, ...downloaded } }));
    yield* shown(yield* bestsLoaded(names, addDownloaded));
    yield* timed("session bests ready");
  });

  return {
    view,
    loaded: (session: SessionKey, names: readonly string[]) =>
      names.length === 0
        ? shown(NO_BESTS)
        : storedThenAsked(session, names).pipe(
            bugsAsFailures,
            Effect.catch((failure) => logged("Error loading athlete bests:")(failure).pipe(Effect.andThen(shown(NO_BESTS)))),
          ),
  };
}
