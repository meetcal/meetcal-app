import * as Effect from "effect/Effect";
import { useCallback, useEffect, useRef } from "react";

import { useLatestRun } from "@/hooks/useLatestRun";
import { logged } from "@/lib/device-storage";
import { bugsAsFailures } from "@/lib/effects";
import {
  applyCountSaved,
  promptedCountsSaved,
  reviewPromptState,
  shouldRequestReview,
  storeReviewRequested,
} from "@/lib/review-prompt";

export function useFilterApplyReviewPrompt(): () => void {
  const applyCountRef = useRef(0);
  const promptedCountsRef = useRef<number[]>([]);
  const { run, stop } = useLatestRun();

  useEffect(() => {
    void run(
      reviewPromptState.pipe(
        Effect.map((state) => {
          applyCountRef.current = state.applyCount;
          promptedCountsRef.current = state.promptedCounts;
        }),
        Effect.catch(logged("Review prompt: failed to load state", "warn")),
      ),
    );
    return stop;
  }, [run, stop]);

  return useCallback(() => {
    const nextCount = applyCountRef.current + 1;
    applyCountRef.current = nextCount;
    Effect.runFork(
      applyCountSaved(nextCount).pipe(
        bugsAsFailures,
        Effect.catch(logged("Review prompt: failed to persist filter apply count", "warn")),
      ),
    );
    if (!shouldRequestReview(nextCount, promptedCountsRef.current)) return;
    const reviewAsked = Effect.gen(function* () {
      if (!(yield* storeReviewRequested)) return;
      promptedCountsRef.current = [...promptedCountsRef.current, nextCount];
      yield* promptedCountsSaved(promptedCountsRef.current);
    });
    Effect.runFork(
      reviewAsked.pipe(bugsAsFailures, Effect.catch(logged("Review prompt: failed to persist prompted counts", "warn"))),
    );
  }, []);
}
