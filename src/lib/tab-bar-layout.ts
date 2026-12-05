const JS_TAB_BAR_CONTENT_HEIGHT = 55;
const JS_TAB_BAR_MIN_BOTTOM_PADDING = 15;

export function usesNativeTabs(
  platformOS: string,
  platformVersion: string | number,
  isMaestroE2E: boolean,
): boolean {
  if (platformOS !== "ios" || isMaestroE2E) return false;
  const major = parseInt(String(platformVersion), 10);
  return Number.isFinite(major) && major >= 26;
}

export interface JsTabBarLayout {
  height: number;
  paddingBottom: number;
}

export function jsTabBarLayout(insetBottom: number): JsTabBarLayout {
  const paddingBottom = Math.max(insetBottom, JS_TAB_BAR_MIN_BOTTOM_PADDING);
  return { height: JS_TAB_BAR_CONTENT_HEIGHT + paddingBottom, paddingBottom };
}

const PAGE_INDICATOR_GAP = 5;

export function pageIndicatorBottom(insetBottom: number, nativeTabs: boolean): number {
  if (nativeTabs) return insetBottom + PAGE_INDICATOR_GAP;
  return jsTabBarLayout(insetBottom).height + PAGE_INDICATOR_GAP;
}
