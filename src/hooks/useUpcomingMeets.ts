import { useMemo } from "react";
import { getDateInTimeZone, toMeetCalendarDate } from "@/utils/dateTime";
import { Meet } from "@/data/types/meet";

export const UPCOMING_MEETS_MONTHS_RANGE = 3;

interface UseUpcomingMeetsParams {
  availableMeets: Meet[];
  monthsRange?: number;
}

interface UseUpcomingMeetsReturn {
  upcomingMeets: Meet[];
}

function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

function toCalendarDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function getUpcomingMeetsWindow(
  today: Date,
  monthsRange: number,
): { start: string; end: string } {
  const year = today.getFullYear();
  const month = today.getMonth();
  return {
    start: toCalendarDate(new Date(year, month - monthsRange, 1)),
    end: toCalendarDate(new Date(year, month + monthsRange + 1, 0)),
  };
}

export function selectUpcomingMeets(
  availableMeets: Meet[],
  today: Date,
  monthsRange: number,
): Meet[] {
  const window = getUpcomingMeetsWindow(today, monthsRange);

  return availableMeets
    .filter((meet) => {
      const start = toMeetCalendarDate(meet.dates?.start);
      if (!start) return false;
      const end = toMeetCalendarDate(meet.dates?.end) || start;
      return end >= window.start && start <= window.end;
    })
    .sort((a, b) =>
      toMeetCalendarDate(a.dates?.start).localeCompare(
        toMeetCalendarDate(b.dates?.start),
      ),
    );
}

export function useUpcomingMeets({
  availableMeets,
  monthsRange = UPCOMING_MEETS_MONTHS_RANGE,
}: UseUpcomingMeetsParams): UseUpcomingMeetsReturn {
  const upcomingMeets = useMemo(
    () =>
      selectUpcomingMeets(
        availableMeets,
        getDateInTimeZone("America/Los_Angeles"),
        monthsRange,
      ),
    [availableMeets, monthsRange],
  );

  return { upcomingMeets };
}
