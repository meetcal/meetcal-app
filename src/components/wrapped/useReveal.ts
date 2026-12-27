import { useLayoutEffect } from "react";
import { Easing, ReduceMotion, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { usePosterLayout } from "@/components/wrapped/SlideText";
import { REDUCE_MOTION, useAccessibilitySetting } from "@/hooks/useAccessibilitySetting";

export const useStoryReducedMotion = () => useAccessibilitySetting(REDUCE_MOTION, useReducedMotion());

export function useReveal(animate: boolean, duration: number, delay = 0) {
  const waiting = usePosterLayout()?.waiting;
  const progress = useSharedValue(animate ? 0 : 1);
  useLayoutEffect(() => {
    if (!animate || waiting) {
      progress.value = animate ? 0 : 1;
      return;
    }
    progress.value = withDelay(
      delay,
      withTiming(1, { duration, easing: Easing.out(Easing.cubic) }),
      ReduceMotion.Never,
    );
  }, [animate, delay, duration, progress, waiting]);
  return progress;
}
