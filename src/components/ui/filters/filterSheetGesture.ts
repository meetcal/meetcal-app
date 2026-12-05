const SHEET_DRAG_ACTIVATION_PT = 6;
const SHEET_DISMISS_DISTANCE_RATIO = 0.25;
export const SHEET_DISMISS_VELOCITY = 0.8;

export function isSheetDrag(dx: number, dy: number): boolean {
  return dy > SHEET_DRAG_ACTIVATION_PT && Math.abs(dy) > Math.abs(dx);
}

export function shouldDismissSheet(
  dy: number,
  vy: number,
  sheetHeight: number,
): boolean {
  if (dy <= 0) return false;
  if (vy >= SHEET_DISMISS_VELOCITY) return true;
  return sheetHeight > 0 && dy >= sheetHeight * SHEET_DISMISS_DISTANCE_RATIO;
}
