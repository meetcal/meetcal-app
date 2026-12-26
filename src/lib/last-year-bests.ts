import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";

import type { AthleteBests } from "@/data/types/athletes";
import { bestsLoaded } from "@/lib/athlete-bests";
import { viewAtom } from "@/lib/data/view-atom";
import { thrownError } from "@/lib/effects";
import { devWarn } from "@/lib/logger";
import { emptyBests } from "@/lib/year-bests";

const IDLE_TIMEOUT_MS = 500;

export type LastYearBests = AthleteBests | "failed" | null;

const untilIdle = Effect.callback<void>((resume) => {
  const handle = requestIdleCallback(() => resume(Effect.void), { timeout: IDLE_TIMEOUT_MS });
  return Effect.sync(() => cancelIdleCallback(handle));
});

export function lastYearBests() {
  const view = viewAtom<{ name: string | null; bests: LastYearBests }>({ name: null, bests: null });

  return {
    view,
    loaded: (name: string) =>
      untilIdle.pipe(
        Effect.andThen(bestsLoaded([name])),
        Effect.map((byName): LastYearBests => byName[name] ?? emptyBests()),
        Effect.tapError((failure) => Effect.sync(() => devWarn("Could not load last-year bests", thrownError(failure)))),
        Effect.catch(() => Effect.succeed<LastYearBests>("failed")),
        Effect.flatMap((bests) => Atom.set(view, { name, bests })),
      ),
  };
}
