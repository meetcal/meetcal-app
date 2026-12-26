import { MISSING_REFERENCE_VALUE } from "@/lib/reference-values";

export function formatMakeRate(rate: number | null): string {
  return rate === null ? MISSING_REFERENCE_VALUE : `${Math.round(rate)}%`;
}
