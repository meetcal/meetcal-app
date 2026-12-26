import { useEffect, useLayoutEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";
import { Easing, ReduceMotion, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { usePosterLayout } from "@/components/wrapped/SlideText";

export function useStoryReducedMotion() {
  const [reduced, setReduced] = useState(useReducedMotion());
  useEffect(() => {
    let reading = true;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      reading = false;
      setReduced(enabled);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (enabled) => { if (reading) setReduced(enabled); },
      () => { if (reading) setReduced(true); },
    );
    return () => {
      reading = false;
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
