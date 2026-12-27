import * as Effect from "effect/Effect";
import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

import { attempting } from "@/lib/effects";

type AccessibilitySetting = {
  changed: "reduceMotionChanged" | "screenReaderChanged";
  read: () => Promise<boolean>;
  whenUnreadable: boolean;
};

export const REDUCE_MOTION: AccessibilitySetting = {
  changed: "reduceMotionChanged",
  read: () => AccessibilityInfo.isReduceMotionEnabled(),
  whenUnreadable: true,
};

export const SCREEN_READER: AccessibilitySetting = {
  changed: "screenReaderChanged",
  read: () => AccessibilityInfo.isScreenReaderEnabled(),
  whenUnreadable: false,
};

export function useAccessibilitySetting(setting: AccessibilitySetting, untilRead: boolean): boolean {
  const [enabled, setEnabled] = useState(untilRead);
  useEffect(() => {
    const reading = Effect.runFork(
      attempting(setting.read).pipe(
        Effect.catch(() => Effect.succeed(setting.whenUnreadable)),
        Effect.map(setEnabled),
      ),
    );
    const subscription = AccessibilityInfo.addEventListener(setting.changed, (next) => {
      reading.interruptUnsafe();
      setEnabled(next);
    });
    return () => {
      reading.interruptUnsafe();
      subscription.remove();
    };
  }, [setting]);
  return enabled;
}
