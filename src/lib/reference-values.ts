export const MISSING_REFERENCE_VALUE = "—";

export function formatReferenceKg(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return MISSING_REFERENCE_VALUE;
  return `${value}kg`;
}
