import { useSegments } from "expo-router";
import { useEffect } from "react";

import { isScheduleRoute, splashGate, type SplashGate } from "@/lib/startup-splash";

export function SplashRouteReporter({ gate = splashGate }: { gate?: SplashGate }) {
  const onSchedule = isScheduleRoute(useSegments() as readonly string[]);

  useEffect(() => {
    if (onSchedule === null || gate.isHidden()) return;
    gate.setRoute(onSchedule);
  }, [gate, onSchedule]);

  return null;
}
