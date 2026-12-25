type ZonedDateParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

export const PARTS_FORMATTER_CACHE_LIMIT = 32;
const DST_PROBE_WINDOW_MS = 14 * 60 * 60 * 1000;
const MS_PER_MINUTE = 60 * 1000;

const PARTS_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function assertTimeZone(timeZone: unknown): asserts timeZone is string {
  if (typeof timeZone !== "string" || timeZone.trim().length === 0) {
    throw new Error(`Invalid time zone: ${JSON.stringify(timeZone)}`);
  }
}

function getPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  assertTimeZone(timeZone);
  const cached = PARTS_FORMATTER_CACHE.get(timeZone);
  if (cached) return cached;

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  while (PARTS_FORMATTER_CACHE.size >= PARTS_FORMATTER_CACHE_LIMIT) {
    const oldest = PARTS_FORMATTER_CACHE.keys().next();
    if (oldest.done) break;
    PARTS_FORMATTER_CACHE.delete(oldest.value);
  }
  PARTS_FORMATTER_CACHE.set(timeZone, formatter);
  return formatter;
}

function normalizeHour(hour: number): number {
  return hour === 24 ? 0 : hour;
}

export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== "string") return false;
  try {
    getPartsFormatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

function getZonedParts(timeZone: string, instant: Date): ZonedDateParts {
  const parts = getPartsFormatter(timeZone).formatToParts(instant);

  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? "0");

  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: normalizeHour(read("hour")),
    minute: read("minute"),
  };
}

function toUtcTimestamp(parts: ZonedDateParts): number {
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    0,
    0,
  );
}

function toComparableMinutes(parts: ZonedDateParts): number {
  return (
    Date.UTC(parts.year, parts.month - 1, parts.day, 0, 0, 0, 0) / MS_PER_MINUTE +
    parts.hour * 60 +
    parts.minute
  );
}

export type ClockTime = { hour: number; minute: number };

const CLOCK_TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i;

export function parseClockTime(time: string | null | undefined): ClockTime | null {
  const match = CLOCK_TIME.exec(typeof time === "string" ? time.trim() : "");
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? "0");
  const period = match[4]?.toUpperCase();
  if (minute > 59 || second > 59) return null;
  if (period === undefined) return hour > 23 ? null : { hour, minute };
  if (hour < 1 || hour > 12) return null;
  return { hour: (hour % 12) + (period === "PM" ? 12 : 0), minute };
}

export function clockMinutes(time: string | null | undefined): number | null {
  const clock = parseClockTime(time);
  return clock && clock.hour * 60 + clock.minute;
}

export function formatClockTime({ hour, minute }: ClockTime): string {
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`;
}

export function getOffsetMinutesAtInstant(
  timeZone: string,
  instant: Date,
): number {
  const zonedParts = getZonedParts(timeZone, instant);
  const minuteStart =
    Math.floor(instant.getTime() / MS_PER_MINUTE) * MS_PER_MINUTE;
  return (toUtcTimestamp(zonedParts) - minuteStart) / MS_PER_MINUTE;
}

export type CalendarDay = { year: number; month: number; day: number };

export function isRealCalendarDay({ year, month, day }: CalendarDay): boolean {
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth;
}

export function parseMeetCalendarDay(date: string | null | undefined): CalendarDay | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof date === "string" ? date.trim() : "");
  if (!match) return null;
  const calendarDay = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  return isRealCalendarDay(calendarDay) ? calendarDay : null;
}

export function convertZonedLocalToUTC(
  date: string,
  time: string,
  timeZone: string,
): Date {
  const calendarDay = parseMeetCalendarDay(date);
  if (!calendarDay) {
    throw new Error(`Invalid date: ${date}`);
  }
  const { year, month, day } = calendarDay;
  const clock = parseClockTime(time);
  if (!clock) {
    throw new Error(`Invalid time: ${time}`);
  }
  const { hour, minute } = clock;

  const naiveUtcTimestamp = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const desiredParts: ZonedDateParts = { year, month, day, hour, minute };

  const offsets = Array.from(
    new Set([
      getOffsetMinutesAtInstant(timeZone, new Date(naiveUtcTimestamp)),
      getOffsetMinutesAtInstant(
        timeZone,
        new Date(naiveUtcTimestamp - DST_PROBE_WINDOW_MS),
      ),
      getOffsetMinutesAtInstant(
        timeZone,
        new Date(naiveUtcTimestamp + DST_PROBE_WINDOW_MS),
      ),
    ]),
  );

  const candidateInstants = offsets.map(
    (offsetMinutes) => new Date(naiveUtcTimestamp - offsetMinutes * MS_PER_MINUTE),
  );

  const exactMatches = candidateInstants.filter((candidate) => {
    const parts = getZonedParts(timeZone, candidate);
    return (
      parts.year === desiredParts.year &&
      parts.month === desiredParts.month &&
      parts.day === desiredParts.day &&
      parts.hour === desiredParts.hour &&
      parts.minute === desiredParts.minute
    );
  });

  const [earliestExactMatch] = exactMatches.sort((a, b) => a.getTime() - b.getTime());
  if (earliestExactMatch) return earliestExactMatch;

  const desiredMinutes = toComparableMinutes(desiredParts);
  const decorated = candidateInstants.map((candidate) => {
    const candidateParts = getZonedParts(timeZone, candidate);
    const diffMinutes = toComparableMinutes(candidateParts) - desiredMinutes;
    return { candidate, diffMinutes };
  });

  const [nearestFuture] = decorated
    .filter((item) => item.diffMinutes >= 0)
    .sort((a, b) => a.diffMinutes - b.diffMinutes);

  if (nearestFuture) {
    return nearestFuture.candidate;
  }

  const [nearest] = decorated.sort(
    (a, b) => Math.abs(a.diffMinutes) - Math.abs(b.diffMinutes),
  );
  if (!nearest) {
    throw new Error(`No instant for ${date} ${time} in ${timeZone}`);
  }
  return nearest.candidate;
}

export function sessionStartMs(
  session: { date?: string; startTime?: string },
  timeZone: string | null,
): number | null {
  if (!timeZone || !session.date || !session.startTime) return null;
  try {
    return convertZonedLocalToUTC(session.date, session.startTime, timeZone).getTime();
  } catch {
    return null;
  }
}

const ABBREVIATION_FORMATTER_CACHE_LIMIT = 32;

const abbreviationFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getAbbreviationFormatter(timeZoneIdentifier: string): Intl.DateTimeFormat {
  const cached = abbreviationFormatterCache.get(timeZoneIdentifier);
  if (cached) return cached;

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timeZoneIdentifier,
    timeZoneName: "short",
  });

  while (abbreviationFormatterCache.size >= ABBREVIATION_FORMATTER_CACHE_LIMIT) {
    const oldest = abbreviationFormatterCache.keys().next();
    if (oldest.done) break;
    abbreviationFormatterCache.delete(oldest.value);
  }
  abbreviationFormatterCache.set(timeZoneIdentifier, formatter);
  return formatter;
}

const LETTER_ZONE_NAME = /^[A-Z]{2,5}$/;

export function formatGmtOffset(offsetMinutes: number): string {
  if (offsetMinutes === 0) return "GMT";
  const sign = offsetMinutes > 0 ? "+" : "-";
  const hours = Math.floor(Math.abs(offsetMinutes) / 60);
  const minutes = Math.abs(offsetMinutes) % 60;
  return `GMT${sign}${hours}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}`;
}

export function getTimeZoneAbbreviation(
  timeZoneIdentifier: string,
  instant: Date = new Date(),
): string {
  try {
    const name = getAbbreviationFormatter(timeZoneIdentifier)
      .formatToParts(instant)
      .find((part) => part.type === "timeZoneName")?.value;
    if (name && LETTER_ZONE_NAME.test(name)) return name;
    return formatGmtOffset(getOffsetMinutesAtInstant(timeZoneIdentifier, instant));
  } catch {
    return "Local";
  }
}

export interface MeetZone {
  timeZoneIdentifier: string;
  abbreviation: string;
}

const ZONE_LABEL_PROBE_TIME = "12:00";
const ZONE_LABEL_CACHE_LIMIT = 64;
const zoneLabelCache = new Map<string, string>();

export function meetTimeZoneLabel(
  meet: MeetZone | null | undefined,
  dateYmd: string | null | undefined,
): string {
  if (!meet) return "";
  const datePart = typeof dateYmd === "string" ? dateYmd.trim().split("T")[0] : "";
  if (!datePart) return meet.abbreviation;
  const key = `${meet.timeZoneIdentifier}|${datePart}`;
  const cached = zoneLabelCache.get(key);
  if (cached !== undefined) return cached;

  let label: string;
  try {
    const noon = convertZonedLocalToUTC(datePart, ZONE_LABEL_PROBE_TIME, meet.timeZoneIdentifier);
    label = getTimeZoneAbbreviation(meet.timeZoneIdentifier, noon);
  } catch {
    return meet.abbreviation;
  }
  while (zoneLabelCache.size >= ZONE_LABEL_CACHE_LIMIT) {
    const oldest = zoneLabelCache.keys().next();
    if (oldest.done) break;
    zoneLabelCache.delete(oldest.value);
  }
  zoneLabelCache.set(key, label);
  return label;
}

export interface MeetTimeZoneSource {
  time?: { timeZone?: string; timeZoneIdentifier?: string } | null;
  timeZoneUnknown?: boolean;
}

export function resolvedMeetTimeZone(meet: MeetTimeZoneSource | null | undefined): string | null {
  if (!meet?.time || meet.timeZoneUnknown === true) return null;
  const { timeZone, timeZoneIdentifier } = meet.time;
  if (typeof timeZone === "string" && timeZone.trim() === "") return null;
  return isValidTimeZone(timeZoneIdentifier) ? timeZoneIdentifier : null;
}

export type MeetZoneSource = MeetTimeZoneSource & {
  time?: (MeetTimeZoneSource["time"] & { abbreviation?: string }) | null;
};

export function knownMeetZone(meet: MeetZoneSource | null | undefined): MeetZone | null {
  const timeZoneIdentifier = resolvedMeetTimeZone(meet);
  if (timeZoneIdentifier === null) return null;
  return { timeZoneIdentifier, abbreviation: meet?.time?.abbreviation ?? "" };
}
