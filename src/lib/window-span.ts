export interface WindowSpan {
  windowWidth: number;
  insetLeft: number;
  insetRight: number;
}

export function usableWidth({ windowWidth, insetLeft, insetRight }: WindowSpan): number {
  return Math.max(0, windowWidth - insetLeft - insetRight);
}
