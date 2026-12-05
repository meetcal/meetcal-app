import type { Href } from "expo-router";
import { isInternalRoutePath } from "@/utils/deepLinks";

export interface OriginRouter {
  dismissTo: (href: Href) => void;
  replace: (href: Href) => void;
  back: () => void;
  canGoBack: () => boolean;
}

export const DEFAULT_ORIGIN: Href = "/(tabs)/(index)";

export function originHref(from: unknown): Href | null {
  return isInternalRoutePath(from) ? (from as Href) : null;
}

export function originRouteParam(from: string): string {
  return from.replace(/%/g, "%25");
}

export function returnToOrigin(
  router: OriginRouter,
  from: unknown,
  fallback: Href = DEFAULT_ORIGIN,
): void {
  const href = originHref(from);
  if (href) {
    router.dismissTo(href);
    return;
  }
  if (router.canGoBack()) {
    router.back();
    return;
  }
  router.replace(fallback);
}
