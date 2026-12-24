import { usableWidth, type WindowSpan } from "@/lib/window-span";

export const ATHLETE_PANE_MIN_USABLE_WIDTH = 700;

export const ATHLETE_LIST_MAX_WIDTH = 480;

export interface AthletePaneLayout {
  showsPane: boolean;
  listWidth: number;
}

export function athletePaneLayout(
  span: WindowSpan,
  { hasAthletes }: { hasAthletes: boolean },
): AthletePaneLayout {
  const usable = usableWidth(span);
  if (!hasAthletes || usable < ATHLETE_PANE_MIN_USABLE_WIDTH) return { showsPane: false, listWidth: usable };
  const listWidthToWindowCenter = span.windowWidth / 2 - span.insetLeft;
  return { showsPane: true, listWidth: Math.min(listWidthToWindowCenter, ATHLETE_LIST_MAX_WIDTH) };
}
