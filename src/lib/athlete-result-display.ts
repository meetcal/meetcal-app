import type { AppColors } from "@/constants/Colors";
import { Palette } from "@/constants/Palette";
import { MISSING_REFERENCE_VALUE } from "@/lib/reference-values";
import type { AthleteMeetResult } from "@/types/athlete-results";

const MIDDLING_RATE_COLOR = Palette.systemOrange;
const GOOD_RATE_MIN = 80;
const POOR_RATE_BELOW = 70;

export function formatResultDate(date: string | null | undefined): string {
  if (!date) return "";
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed.toLocaleDateString(undefined, { timeZone: "UTC" });
}

export function formatRate(rate: number | null): string {
  return rate === null ? MISSING_REFERENCE_VALUE : `${rate.toFixed(1)}%`;
}

export function getRateColor(
  rate: number | null,
  colors: Pick<AppColors, "success" | "fail" | "secondaryText">,
): string {
  if (rate === null) return colors.secondaryText;
  if (rate >= GOOD_RATE_MIN) return colors.success;
  if (rate < POOR_RATE_BELOW) return colors.fail;
  return MIDDLING_RATE_COLOR;
}

export function meetResultKey(result: AthleteMeetResult, index: number): string {
  return `${result.event_id}-${result.meet}-${result.date}-${result.name}-${index}`;
}
