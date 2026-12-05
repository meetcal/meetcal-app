import { DaySchedule, Schedule } from "@/types/schedule";

export { formatGmtOffset, getTimeZoneAbbreviation } from "@/utils/timezone";

export function formatIsoDateTitle(sourceDate: string): string | null {
  if (!sourceDate) return null;

  const parsed = ISO_DATE_REGEX.test(sourceDate.split("T")[0] ?? "")
    ? meetCalendarDateAnchor(toMeetCalendarDate(sourceDate))
    : new Date(sourceDate);
  if (!parsed || Number.isNaN(parsed.getTime())) return null;

  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}

export function formatDayTitle(day: DaySchedule): string {
  const sourceDate = day.fullDate || day.date;
  if (!sourceDate) return day.date;
  return formatIsoDateTitle(sourceDate) ?? day.date;
}

export function meetCalendarDateAnchor(
  dateIso: string | null | undefined,
): Date | null {
  if (typeof dateIso !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateIso.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) return null;
  return new Date(Date.UTC(year, month - 1, day, 12));
}

export function calculateInitialPage(
  scheduleData: Schedule,
  timeZone?: string,
): number {
  if (!scheduleData || scheduleData.length === 0) return 0;

  const today = timeZone
    ? getCalendarDateInTimeZone(timeZone)
    : utcCalendarDate(new Date());

  const currentDateIndex = scheduleData.findIndex(
    (day) => day.fullDate != null && day.fullDate >= today,
  );

  if (currentDateIndex === -1) {
    return scheduleData.length - 1;
  }

  return currentDateIndex;
}

export function getDateInTimeZone(timeZone: string, now: Date = new Date()): Date {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
    }).formatToParts(now);

    const year = Number(
      parts.find((part) => part.type === "year")?.value ?? "0",
    );
    const month = Number(
      parts.find((part) => part.type === "month")?.value ?? "1",
    );
    const day = Number(
      parts.find((part) => part.type === "day")?.value ?? "1",
    );

    return new Date(year, month - 1, day);
  } catch {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }
}

export function getCalendarDateInTimeZone(
  timeZone: string,
  now: Date = new Date(),
): string {
  const localMidnight = getDateInTimeZone(timeZone, now);
  const pad = (value: number) => value.toString().padStart(2, "0");
  return `${localMidnight.getFullYear()}-${pad(localMidnight.getMonth() + 1)}-${pad(
    localMidnight.getDate(),
  )}`;
}

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function toMeetCalendarDate(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  const [datePart = ""] = value.split("T");
  return ISO_DATE_REGEX.test(datePart) && meetCalendarDateAnchor(datePart)
    ? datePart
    : "";
}

const ANYWHERE_ON_EARTH_OFFSET_MS = 12 * 60 * 60 * 1000;

export function getAnywhereOnEarthDate(now: Date = new Date()): string {
  return utcCalendarDate(new Date(now.getTime() - ANYWHERE_ON_EARTH_OFFSET_MS));
}

export function utcCalendarDate(instant: Date): string {
  const [datePart = ""] = instant.toISOString().split("T");
  return datePart;
}

export const ATTEMPT_HISTORY_YEARS = 2;

export const YEAR_BESTS_YEARS = 1;

export function getHistoryCutoffDate(
  years: number,
  now: Date = new Date(),
): string {
  const cutoff = new Date(
    Date.UTC(now.getUTCFullYear() - years, now.getUTCMonth(), now.getUTCDate()),
  );
  return utcCalendarDate(cutoff);
}
