import {
  toMeetCalendarDate,
  utcCalendarDate,
} from "@/utils/dateTime";
import { parseMeetCalendarDay } from "@/utils/timezone";
import { formatDistanceToNow } from "date-fns/formatDistanceToNow";

export type DownloadStatus = {
  isDownloaded: boolean;
  lastSynced: number | null;
  isUnreadable?: boolean;
};

export type DownloadStatusesLoad = "loading" | "loaded" | "failed";

const DOWNLOADABLE_MEET_WINDOW_DAYS = 21;

function shiftCalendarDate(from: string, days: number): string {
  const calendarDay = parseMeetCalendarDay(from);
  if (!calendarDay) throw new Error(`Invalid date: ${from}`);
  const { year, month, day } = calendarDay;
  return utcCalendarDate(new Date(Date.UTC(year, month - 1, day + days)));
}

export function selectDownloadableMeets<
  T extends { dates?: { start?: string; end?: string } | null },
>(meets: T[], today: string): T[] {
  const windowEnd = shiftCalendarDate(today, DOWNLOADABLE_MEET_WINDOW_DAYS);

  return meets.filter((meet) => {
    const start = toMeetCalendarDate(meet?.dates?.start);
    if (!start) return false;
    const end = toMeetCalendarDate(meet?.dates?.end);
    if (!end) return false;

    const isUpcoming = start >= today && start <= windowEnd;
    const isOngoing = start < today && end >= today;
    return isUpcoming || isOngoing;
  });
}

export const isDownloadIncomplete = (status: DownloadStatus | undefined) =>
  status !== undefined && status.isDownloaded && !status.lastSynced && !status.isUnreadable;

export function describeDownloadStatus(
  load: DownloadStatusesLoad,
  status: DownloadStatus | undefined,
): string {
  if (load === "failed" || (load === "loaded" && status?.isUnreadable)) return "Couldn't read offline data";
  if (load === "loading" || !status) return "Checking…";
  if (isDownloadIncomplete(status)) return "Download incomplete";
  if (!status.lastSynced) return "Not downloaded yet";
  return `Last synced ${formatDistanceToNow(new Date(status.lastSynced), { addSuffix: true })}`;
}

export function isRowStatusKnown(
  load: DownloadStatusesLoad,
  status: DownloadStatus | undefined,
): boolean {
  return load === "loaded" && status !== undefined;
}

export const getMeetDownloadId = (meetName: string) => `meet:${meetName}`;
