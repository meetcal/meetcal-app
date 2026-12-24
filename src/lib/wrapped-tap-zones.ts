import { usableWidth, type WindowSpan } from "@/lib/window-span";

const WRAPPED_BACK_ZONE = 0.3;
const WRAPPED_NEXT_ZONE = 0.7;

export type WrappedTapZoneInput = WindowSpan & { pageX: number };

export function wrappedTapDirection({
  pageX,
  ...span
}: WrappedTapZoneInput): -1 | 0 | 1 {
  const width = usableWidth(span);
  if (!(width > 0) || !Number.isFinite(pageX)) return 0;
  const x = pageX - span.insetLeft;
  if (x < width * WRAPPED_BACK_ZONE) return -1;
  if (x > width * WRAPPED_NEXT_ZONE) return 1;
  return 0;
}
