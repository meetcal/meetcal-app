export const DROPDOWN_GAP = 6;
export const DROPDOWN_MIN_HEIGHT = 112;

export function dropdownFit({ fieldBottom, visibleBottom }: { fieldBottom: number; visibleBottom: number }): {
  maxHeight: number;
  scrollBy: number;
} {
  const room = visibleBottom - fieldBottom - 2 * DROPDOWN_GAP;
  return {
    maxHeight: Math.max(room, DROPDOWN_MIN_HEIGHT),
    scrollBy: Math.max(DROPDOWN_MIN_HEIGHT - room, 0),
  };
}
