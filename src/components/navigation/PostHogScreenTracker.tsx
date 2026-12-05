import { usePathname } from "expo-router";
import { useEffect } from "react";

import { posthog } from "@/lib/posthog";

export function PostHogScreenTracker(): null {
  const pathname = usePathname();

  useEffect(() => {
    if (!pathname) return;
    void posthog.screen(pathname).catch((error: unknown) => {
      if (__DEV__) console.warn("[posthog] screen capture failed", error);
    });
  }, [pathname]);

  return null;
}
