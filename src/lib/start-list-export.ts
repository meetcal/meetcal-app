import * as Effect from "effect/Effect";
import * as FileSystem from "expo-file-system";
import * as Sharing from "expo-sharing";

import type { LiftResult } from "@/data/types/athletes";
import { isSamePlatform } from "@/lib/athletes";
import { AttemptFailed, attempting, caught } from "@/lib/effects";
import { platformSessionTimes } from "@/lib/schedule-lookup";
import { sharingRequired } from "@/lib/share-image";
import {
  compareCalendarDates,
  compareStartTimes,
  createNameComparator,
  formatSessionDisplayDate,
} from "@/lib/start-list-utils";
import type { SessionDetails } from "@/types/start-list";
import { formatTo12Hour } from "@/utils/time";

export interface SessionExportRow {
  athlete: LiftResult;
  sessionNumber: number;
  platform: string;
  date: string;
  displayDate: string;
  startTime: string;
  weighInTime: string;
  weightClass: string;
}

export interface SessionExportRows {
  rows: SessionExportRow[];
  unscheduled: LiftResult[];
}

export function buildSessionExportRows(
  athletes: readonly LiftResult[],
  getSessionDetails: (sessionNumber: number) => SessionDetails | null,
): SessionExportRows {
  const rows: SessionExportRow[] = [];
  const unscheduled: LiftResult[] = [];
  for (const athlete of athletes) {
    if (!athlete.session) continue;
    const sessionNumber = athlete.session.number;
    const details = getSessionDetails(sessionNumber);
    if (!details) {
      unscheduled.push(athlete);
      continue;
    }
    const platform = athlete.session.platform || "";
    const platformDetails = details.platforms.find((candidate) =>
      isSamePlatform(candidate.platform, platform),
    );
    const { startTime, weighInTime } = platformSessionTimes(details, platformDetails);
    rows.push({
      athlete,
      sessionNumber,
      platform,
      date: details.date,
      displayDate: details.displayDate,
      startTime,
      weighInTime,
      weightClass: athlete.weightClass,
    });
  }
  return { rows, unscheduled };
}

export function describeIncompleteShare(total: number, included: number): string | null {
  const missing = total - included;
  if (missing <= 0) return null;
  const athletes = (count: number) => `${count} athlete${count === 1 ? "" : "s"}`;
  return `${athletes(missing)} of ${total} ${missing === 1 ? "has" : "have"} no session on the schedule yet and won't be included. Share anyway?`;
}

export function csvEscape(value: string): string {
  const escaped = value.replace(/"/g, '""');
  return /[",\n]/.test(escaped) ? `"${escaped}"` : escaped;
}

const SCHEDULE_CSV_HEADER = [
  "Group",
  "Meet",
  "Name",
  "Weight Class",
  "Session",
  "Platform",
  "Date",
  "Start Time",
];

export function buildScheduleCsv(
  rows: readonly SessionExportRow[],
  { group, meet }: { group: string; meet: string },
): string {
  const compareNames = createNameComparator();
  const ordered = [...rows].sort((a, b) => {
    const dateOrder = compareCalendarDates(a.date, b.date);
    if (dateOrder !== 0) return dateOrder;
    const timeOrder = compareStartTimes(a.startTime, b.startTime);
    if (timeOrder !== 0) return timeOrder;
    return compareNames(a.athlete.name, b.athlete.name);
  });
  const lines = [SCHEDULE_CSV_HEADER];
  for (const row of ordered) {
    lines.push([
      group,
      meet,
      row.athlete.name || "",
      row.athlete.weightClass || "",
      row.sessionNumber.toString(),
      row.platform,
      formatSessionDisplayDate(undefined, row.date),
      formatTo12Hour(row.startTime),
    ]);
  }
  return lines.map((cells) => cells.map(csvEscape).join(",")).join("\n");
}

const cacheFile = (fileName: string) =>
  Effect.try({ try: () => new FileSystem.File(FileSystem.Paths.cache, fileName), catch: (cause) => new AttemptFailed(caught(cause)) });

const csvFileWritten = Effect.fnUntraced(function* (csv: string, fileName: string) {
  const file = yield* cacheFile(fileName);
  yield* attempting(() => file.write(csv, { encoding: "utf8" }));
  return file.uri;
});

export const scheduleCsvShared = (csv: string, fileName: string) =>
  sharingRequired.pipe(
    Effect.andThen(csvFileWritten(csv, fileName)),
    Effect.flatMap((uri) =>
      attempting(() =>
        Sharing.shareAsync(uri, {
          mimeType: "text/csv",
          dialogTitle: "Share Schedule CSV",
          UTI: "public.comma-separated-values-text",
        }),
      ),
    ),
  );

export function scheduleCsvFileName(group: string, now: number): string {
  const safeGroup = group
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return `meetcal-schedule-${safeGroup}-${now}.csv`;
}
