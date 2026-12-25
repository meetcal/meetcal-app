import { meetCalendarDateAnchor, toMeetCalendarDate } from "@/utils/dateTime";

export interface ClubMeet {
  meet: string;
  date: string | null;
}

function nameYear(meet: string): number {
  const match = /^\s*(\d{4})\b/.exec(meet);
  return match ? Number(match[1]) : -1;
}

export function clubMeetsNewestFirst(meets: readonly { meet: string; date?: string | null }[]): ClubMeet[] {
  const dates = new Map<string, string | null>();
  for (const { meet, date: given } of meets) {
    const date = toMeetCalendarDate(given) || null;
    if (!dates.has(meet) || (dates.get(meet) === null && date !== null)) dates.set(meet, date);
  }
  return [...dates]
    .map(([meet, date]) => ({ meet, date }))
    .sort((a, b) => {
      if (a.date !== b.date) {
        if (a.date === null) return 1;
        if (b.date === null) return -1;
        return a.date < b.date ? 1 : -1;
      }
      return nameYear(b.meet) - nameYear(a.meet) || a.meet.localeCompare(b.meet);
    });
}

export function formatClubMeetDate(date: string | null): string | null {
  const anchor = meetCalendarDateAnchor(date);
  if (!anchor) return null;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(anchor);
}
