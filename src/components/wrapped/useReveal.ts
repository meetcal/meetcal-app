import * as Effect from "effect/Effect";
import { useEffect, useLayoutEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";
import { Easing, ReduceMotion, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { usePosterLayout } from "@/components/wrapped/SlideText";
import { attempting } from "@/lib/effects";

export function useStoryReducedMotion() {
  const [reduced, setReduced] = useState(useReducedMotion());
  useEffect(() => {
    const reading = Effect.runFork(
      attempting(() => AccessibilityInfo.isReduceMotionEnabled()).pipe(
        Effect.catch(() => Effect.succeed(true)),
        Effect.map(setReduced),
      ),
    );
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      reading.interruptUnsafe();
      setReduced(enabled);
    });
    return () => {
      reading.interruptUnsafe();
      subscription.remove();
    };
  }, []);
  return reduced;
}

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
