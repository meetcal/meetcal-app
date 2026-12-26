import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";

import type { AthleteBests } from "@/data/types/athletes";
import { bestsLoaded } from "@/lib/athlete-bests";
import { bestsKey, type BestsOwner } from "@/lib/athletes";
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
  const view = viewAtom<{ key: string | null; bests: LastYearBests }>({ key: null, bests: null });

  return {
    view,
    loaded: (athlete: BestsOwner) =>
      untilIdle.pipe(
        Effect.andThen(bestsLoaded([athlete])),
        Effect.map((bests): LastYearBests => bests[bestsKey(athlete)] ?? emptyBests()),
        Effect.tapError((failure) => Effect.sync(() => devWarn("Could not load last-year bests", thrownError(failure)))),
        Effect.catch(() => Effect.succeed<LastYearBests>("failed")),
        Effect.flatMap((bests) => Atom.set(view, { key: bestsKey(athlete), bests })),
      ),
  };
}
