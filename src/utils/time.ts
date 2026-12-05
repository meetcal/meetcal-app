const TIME_12H_REGEX = /^(\d{1,2}):(\d{2})(?::[0-5]\d)?\s*(AM|PM)$/i;
const TIME_24H_REGEX = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

function parseTo24Hour(startTime: string): { hour24: number; minutes: number } | null {
  const trimmed = startTime.trim();
  const match12h = trimmed.match(TIME_12H_REGEX);
  if (match12h) {
    const [, hourText = "", minuteText = "", periodText = ""] = match12h;
    const hours = parseInt(hourText, 10);
    const minutes = parseInt(minuteText, 10);
    const period = periodText.toUpperCase();

    if (hours < 1 || hours > 12) {
      console.warn("calculateWeighInTime: hours out of range 1-12", {
        startTime,
        hours,
      });
      return null;
    }
    if (minutes < 0 || minutes > 59) {
      console.warn("calculateWeighInTime: minutes out of range 0-59", {
        startTime,
        minutes,
      });
      return null;
    }
    if (period !== "AM" && period !== "PM") {
      console.warn("calculateWeighInTime: period must be AM or PM", {
        startTime,
        period,
      });
      return null;
    }

    let hour24 = hours;
    if (period === "PM" && hours !== 12) hour24 += 12;
    if (period === "AM" && hours === 12) hour24 = 0;

    return { hour24, minutes };
  }

  const match24h = trimmed.match(TIME_24H_REGEX);
  if (match24h) {
    const [, hourText = "", minuteText = ""] = match24h;
    return {
      hour24: parseInt(hourText, 10),
      minutes: parseInt(minuteText, 10),
    };
  }

  return null;
}

export const AUTO_UNSAVE_DELAY_MS = 2 * 60 * 60 * 1000;

export const WEIGH_IN_LEAD_HOURS = 2;

const WEIGH_IN_UNKNOWN = "";

export function formatTo12Hour(timeStr: string | null | undefined): string {
  if (!timeStr) return "";
  const trimmed = timeStr.trim();

  const match12h = trimmed.match(TIME_12H_REGEX);
  if (match12h) {
    const [, hourText, minuteText, periodText = ""] = match12h;
    return `${Number(hourText)}:${minuteText} ${periodText.toUpperCase()}`;
  }

  const match24h = trimmed.match(TIME_24H_REGEX);
  if (!match24h) return timeStr;

  const hours = Number(match24h[1]);
  return `${hours % 12 || 12}:${match24h[2]} ${hours >= 12 ? "PM" : "AM"}`;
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

  const parsed = parseTo24Hour(startTime);
  if (!parsed) {
    console.warn(
      'calculateWeighInTime: invalid startTime format, expected "HH:MM AM/PM" or "HH:MM[:SS]"',
      { startTime },
    );
    return WEIGH_IN_UNKNOWN;
  }
  const { minutes } = parsed;
  const { hour24 } = parsed;

  let weighInHour = hour24 - WEIGH_IN_LEAD_HOURS;

  if (weighInHour < 0) weighInHour += 24;

  let weighInPeriod: "AM" | "PM" = "AM";
  if (weighInHour >= 12) {
    weighInPeriod = "PM";
    if (weighInHour > 12) weighInHour -= 12;
  }
  if (weighInHour === 0) weighInHour = 12;

  return `${weighInHour}:${minutes.toString().padStart(2, "0")} ${weighInPeriod}`;
}

export function resolveWeighInTime(
  platformStartTime: string | null | undefined,
  publishedWeighIn: string | null | undefined,
): string {
  const published = typeof publishedWeighIn === "string" ? publishedWeighIn.trim() : "";
  if (published) return published;
  return calculateWeighInTime(platformStartTime ?? "");
}
