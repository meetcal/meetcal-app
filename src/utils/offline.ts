import {
  toMeetCalendarDate,
  utcCalendarDate,
} from "@/utils/dateTime";
import {
  formatDistanceToNow,
} from "date-fns";

export type DownloadStatus = {
  isDownloaded: boolean;
  lastSynced: number | null;
  isUnreadable?: boolean;
};

export type DownloadStatusesLoad = "loading" | "loaded" | "failed";

export type DownloadItem = {
  id: string;
  title: string;
  onDownload: () => Promise<void>;
  onDelete: () => Promise<void>;
  status: DownloadStatus | undefined;
  isDownloading: boolean;
};

const DOWNLOADABLE_MEET_WINDOW_DAYS = 21;

function shiftCalendarDate(from: string, days: number): string {
  const [year = NaN, month = NaN, day = NaN] = from.split("-").map(Number);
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

export function describeDownloadStatus(
  load: DownloadStatusesLoad,
  status: DownloadStatus | undefined,
): string {
  if (load === "failed" || (load === "loaded" && status?.isUnreadable)) return "Couldn't read offline data";
  if (load === "loading" || !status) return "Checking…";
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

export const getMeetNameFromDownloadId = (
  id: string,
  meetNames: string[],
): string | null => {
  if (!id.startsWith("meet:")) return null;
  const meetName = id.slice("meet:".length);
  return meetNames.includes(meetName) ? meetName : null;
};

