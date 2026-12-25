import { formatClockTime, parseClockTime } from "@/utils/timezone";

export const AUTO_UNSAVE_DELAY_MS = 2 * 60 * 60 * 1000;

export const WEIGH_IN_LEAD_HOURS = 2;

const WEIGH_IN_UNKNOWN = "";

export function formatTo12Hour(timeStr: string | null | undefined): string {
  if (!timeStr) return "";
  const clock = parseClockTime(timeStr);
  return clock ? formatClockTime(clock) : timeStr;
}

export function hasSessionPassedAutoUnsaveWindow(
  sessionStart: Date,
  now: Date = new Date(),
): boolean {
  const startMs = sessionStart.getTime();
  if (Number.isNaN(startMs)) return false;
  return now.getTime() - startMs >= AUTO_UNSAVE_DELAY_MS;
}

export function calculateWeighInTime(startTime: string): string {
  if (!startTime || !startTime.trim()) return WEIGH_IN_UNKNOWN;

  const parsed = parseClockTime(startTime);
  if (!parsed) {
    console.warn(
      'calculateWeighInTime: invalid startTime format, expected "HH:MM AM/PM" or "HH:MM[:SS]"',
      { startTime },
    );
    return WEIGH_IN_UNKNOWN;
  }
  return formatClockTime({
    hour: (parsed.hour - WEIGH_IN_LEAD_HOURS + 24) % 24,
    minute: parsed.minute,
  });
}

export function resolveWeighInTime(
  platformStartTime: string | null | undefined,
  publishedWeighIn: string | null | undefined,
): string {
  const published = typeof publishedWeighIn === "string" ? publishedWeighIn.trim() : "";
  if (published) return published;
  return calculateWeighInTime(platformStartTime ?? "");
}
