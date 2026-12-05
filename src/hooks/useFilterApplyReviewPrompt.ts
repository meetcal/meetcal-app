import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef } from "react";

import {
  loadReviewPromptState,
  REVIEW_COUNT_KEY,
  REVIEW_PROMPTED_KEY,
  requestStoreReview,
  shouldRequestReview,
} from "@/lib/review-prompt";

export function useFilterApplyReviewPrompt(): () => void {
  const applyCountRef = useRef(0);
  const promptedCountsRef = useRef<number[]>([]);

  useEffect(() => {
    let isMounted = true;
    loadReviewPromptState()
      .then((state) => {
        if (!isMounted) return;
        applyCountRef.current = state.applyCount;
        promptedCountsRef.current = state.promptedCounts;
      })
      .catch((error) => {
        console.warn("Review prompt: failed to load state", error);
      });
    return () => {
      isMounted = false;
    };
  }, []);

  return useCallback(() => {
    const nextCount = applyCountRef.current + 1;
    applyCountRef.current = nextCount;
    AsyncStorage.setItem(REVIEW_COUNT_KEY, String(nextCount)).catch((error) => {
      console.warn("Review prompt: failed to persist filter apply count", error);
    });
    if (!shouldRequestReview(nextCount, promptedCountsRef.current)) return;
    void requestStoreReview()
      .then((requested) => {
        if (!requested) return;
        const updated = [...promptedCountsRef.current, nextCount];
        promptedCountsRef.current = updated;
        return AsyncStorage.setItem(REVIEW_PROMPTED_KEY, JSON.stringify(updated));
      })
      .catch((error) => {
        console.warn("Review prompt: failed to persist prompted counts", error);
      });
  }, []);
}
