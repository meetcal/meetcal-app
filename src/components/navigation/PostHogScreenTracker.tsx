import * as Effect from "effect/Effect";
import { usePathname } from "expo-router";
import { useEffect } from "react";

import { attempting, thrownError } from "@/lib/effects";
import { devWarn } from "@/lib/logger";
import { posthog } from "@/lib/posthog";

export function PostHogScreenTracker(): null {
  const pathname = usePathname();

  useEffect(() => {
    if (!pathname) return;
    Effect.runFork(
      attempting(() => posthog.screen(pathname)).pipe(
        Effect.catch((failure) => Effect.sync(() => devWarn("[posthog] screen capture failed", thrownError(failure)))),
      ),
    );
  }, [pathname]);

  return null;
}
