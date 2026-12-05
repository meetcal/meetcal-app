const WRAPPED_BACK_ZONE = 0.3;
const WRAPPED_NEXT_ZONE = 0.7;

export type WrappedTapZoneInput = {
  pageX: number;
  windowWidth: number;
  insetLeft: number;
  insetRight: number;
};

export function wrappedTapDirection({
  pageX,
  windowWidth,
  insetLeft,
  insetRight,
}: WrappedTapZoneInput): -1 | 0 | 1 {
  const usableWidth = windowWidth - insetLeft - insetRight;
  if (!(usableWidth > 0) || !Number.isFinite(pageX)) return 0;
  const x = pageX - insetLeft;
  if (x < usableWidth * WRAPPED_BACK_ZONE) return -1;
  if (x > usableWidth * WRAPPED_NEXT_ZONE) return 1;
  return 0;
}
