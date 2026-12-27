import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Calendar from "expo-calendar/legacy";
import { Platform } from "react-native";
import { createWriteChain, inTurn } from "@/lib/data/write-chain";
import { decoding, logged, loggedAs, removeStored, storage, storedText, storeJson } from "@/lib/device-storage";
import { bugsAsFailures, caught, thrownError, type Caught } from "@/lib/effects";
import { isRecord } from "@/lib/is-record";
import { MeetName } from "@/data/types/meet";
import {
  formatTimeWithZone,
  getMeetVenueLocation,
  meetConfig,
} from "@/data/meets/config";
import { createSessionDetailsDeepLink } from "@/utils/deepLinks";
import { convertZonedLocalToUTC, resolvedMeetTimeZone } from "@/utils/timezone";
import { makeLookupKey } from "@/utils/session";
import { hasCalendarTimes } from "@/lib/calendar-export";
import { buildSessionScheduleLookup } from "@/lib/saved-schedule-lookup";
import type { SessionScheduleLookup } from "@/types/saved";
import type { Schedule } from "@/types/schedule";

class DeviceCalendarFailed extends Data.TaggedError("DeviceCalendarFailed")<Caught> {}

class CalendarNotWritten extends Data.TaggedError("CalendarNotWritten")<{ message: string }> {}

const deviceCalendar = <A>(use: () => Promise<A>): Effect.Effect<A, DeviceCalendarFailed> =>
  Effect.tryPromise({ try: use, catch: (cause) => new DeviceCalendarFailed(caught(cause)) });

const eventCalendars = deviceCalendar(() => Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT));

const calendarAccessGranted = deviceCalendar(() => Calendar.getCalendarPermissionsAsync()).pipe(
  Effect.map(({ status }) => status === "granted"),
);

export const calendarAccess = Effect.gen(function* () {
  if (yield* calendarAccessGranted) return true;
  const { status } = yield* deviceCalendar(() => Calendar.requestCalendarPermissionsAsync());
  return status === "granted";
});

export type CalendarSession = {
  date: string;
  startTime: string;
  weighInTime: string;
  sessionNumber: string;
  platform: string;
  weightClass: string;
  meet: MeetName;
};

export type CalendarDestination = {
  id: string;
  label: string;
  title: string;
  ownerAccount?: string | null;
  isPrimary?: boolean;
  sourceName?: string | null;
};

export type CalendarWriteResult = {
  total: number;
  created: number;
  updated: number;
  failed: number;
};

const MAX_ANDROID_INT = 2_147_483_647;
const PREFERRED_ANDROID_CALENDAR_ID_KEY = "@preferred_android_calendar_id";
const CALENDAR_EVENT_IDS_KEY = "@calendar_event_ids_v1";
type WritableCalendar = Awaited<
  ReturnType<typeof Calendar.getCalendarsAsync>
>[number];

function isAndroidSafeCalendarId(calendarId: string): boolean {
  if (!/^\d+$/.test(calendarId)) {
    return true;
  }

  return Number(calendarId) <= MAX_ANDROID_INT;
}

function isWritableAndroidCalendar(calendar: WritableCalendar): boolean {
  return calendar.allowsModifications && isAndroidSafeCalendarId(calendar.id);
}

function compareAndroidCalendars(
  left: WritableCalendar,
  right: WritableCalendar,
): number {
  const leftPrimary = left.isPrimary ? 1 : 0;
  const rightPrimary = right.isPrimary ? 1 : 0;
  if (leftPrimary !== rightPrimary) {
    return rightPrimary - leftPrimary;
  }

  const leftLocal = left.source?.isLocalAccount ? 1 : 0;
  const rightLocal = right.source?.isLocalAccount ? 1 : 0;
  if (leftLocal !== rightLocal) {
    return leftLocal - rightLocal;
  }

  const leftHasOwner = left.ownerAccount ? 1 : 0;
  const rightHasOwner = right.ownerAccount ? 1 : 0;
  if (leftHasOwner !== rightHasOwner) {
    return rightHasOwner - leftHasOwner;
  }

  return (left.title || "").localeCompare(right.title || "");
}

function buildCalendarLabel(calendar: WritableCalendar): string {
  const parts = [calendar.title];
  if (calendar.ownerAccount && calendar.ownerAccount !== calendar.title) {
    parts.push(calendar.ownerAccount);
  } else if (
    calendar.source?.name &&
    calendar.source.name !== calendar.title
  ) {
    parts.push(calendar.source.name);
  }

  if (calendar.isPrimary) {
    parts.push("Primary");
  }

  return parts.filter(Boolean).join(" - ");
}

function toCalendarDestination(
  calendar: WritableCalendar,
): CalendarDestination {
  return {
    id: calendar.id,
    label: buildCalendarLabel(calendar),
    title: calendar.title,
    ownerAccount: calendar.ownerAccount,
    isPrimary: calendar.isPrimary,
    sourceName: calendar.source?.name ?? null,
  };
}

const defaultIosCalendarId = Effect.gen(function* () {
  const preferred = yield* deviceCalendar(() => Calendar.getDefaultCalendarAsync()).pipe(
    Effect.catch(loggedAs(null, "Calendar: failed to load default iOS calendar", "warn")),
  );
  if (preferred?.id) return preferred.id;

  const fallback = (yield* eventCalendars).find((calendar) => calendar.allowsModifications);
  if (!fallback) {
    return yield* new CalendarNotWritten({
      message: "No suitable calendar found. Please make sure you have at least one calendar set up on your device.",
    });
  }
  return fallback.id;
});

const calendarEventInput = Effect.fnUntraced(function* (session: CalendarSession) {
  const timeZone = resolvedMeetTimeZone(yield* meetConfig(session.meet));
  if (timeZone === null) {
    return yield* new CalendarNotWritten({
      message: "This meet's time zone isn't known yet, so its sessions can't be added to your calendar. Try again later.",
    });
  }
  return yield* Effect.try({
    try: () => eventFields(session, timeZone),
    catch: (cause) => new DeviceCalendarFailed(caught(cause)),
  });
});

function eventFields(session: CalendarSession, timeZone: string) {
  const startDate = convertZonedLocalToUTC(session.date, session.startTime, timeZone);
  const endDate = new Date(startDate.getTime() + 2 * 60 * 60 * 1000);
  const deepLinkUrl = createSessionDetailsDeepLink({
    meet: session.meet,
    sessionNumber: session.sessionNumber,
    platform: session.platform,
  });

  return {
    title: `Session ${session.sessionNumber} - Platform ${session.platform}`,
    ...calendarEventDetails(session),
    startDate,
    endDate,
    timeZone,
    url: deepLinkUrl,
    alarms: [
      {
        relativeOffset: -60,
      },
    ],
  };
}

export function calendarEventDetails(
  session: CalendarSession,
): { location: string; notes: string } {
  const location = getMeetVenueLocation(session.meet);
  return { location, notes: withWeighInNote(`Weight Class: ${session.weightClass}`, weighInNote(session)) };
}

export function readableCalendarFailure(failure: unknown): CalendarNotWritten {
  if (failure instanceof CalendarNotWritten) return failure;

  const message = Platform.select({
    ios: "Could not add events to calendar. Please try again.",
    android:
      "Could not add events to calendar. Please make sure you have a calendar account configured and try again.",
    default: "Could not add events to calendar. Please try again.",
  });
  if (failure) console.error("Calendar operation failed:", thrownError(failure));
  return new CalendarNotWritten({ message: message ?? "Could not add events to calendar. Please try again." });
}

export const writableCalendars = eventCalendars.pipe(
  Effect.map((calendars): CalendarDestination[] =>
    Platform.OS === "android"
      ? calendars.filter(isWritableAndroidCalendar).sort(compareAndroidCalendars).map(toCalendarDestination)
      : calendars.filter((calendar) => calendar.allowsModifications).map(toCalendarDestination),
  ),
);

export const preferredCalendarSaved = (calendarId: string) =>
  storage(() => AsyncStorage.setItem(PREFERRED_ANDROID_CALENDAR_ID_KEY, calendarId));

export const preferredCalendarCleared = removeStored(PREFERRED_ANDROID_CALENDAR_ID_KEY);

export const preferredCalendar = Effect.gen(function* () {
  const [preferredCalendarId, calendars] = yield* Effect.all(
    [storedText(PREFERRED_ANDROID_CALENDAR_ID_KEY), writableCalendars],
    { concurrency: "unbounded" },
  );
  if (!preferredCalendarId) return null;

  const selected = calendars.find((calendar) => calendar.id === preferredCalendarId) ?? null;
  if (!selected) {
    console.warn("Calendar: stored Android calendar no longer available, clearing preference", { preferredCalendarId });
    yield* preferredCalendarCleared;
  }
  return selected;
});

export function calendarEventKey(
  session: Pick<CalendarSession, "meet" | "sessionNumber" | "platform">,
  calendarId: string,
): string {
  return `${calendarId}${sessionKeySuffix(session.meet, makeLookupKey(session.sessionNumber, session.platform))}`;
}

function sessionKeySuffix(meet: MeetName, lookupKey: string): string {
  return `|${meet}|${lookupKey}`;
}

function defaultCalendarEventId(
  eventIds: Record<string, string>,
  session: Pick<CalendarSession, "meet" | "sessionNumber" | "platform">,
): string | undefined {
  if (Platform.OS !== "ios") return undefined;
  const suffix = sessionKeySuffix(session.meet, makeLookupKey(session.sessionNumber, session.platform));
  return Object.entries(eventIds).find(([key]) => key.endsWith(suffix))?.[1];
}

let unpersistedEventIds: Record<string, string> = {};

export function clearUnpersistedCalendarEventIds(): void {
  unpersistedEventIds = {};
}

function eventIdsFrom(raw: string): Record<string, string> {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) return {};
  return Object.fromEntries(
    Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""),
  );
}

const storedEventIds = Effect.gen(function* () {
  const raw = yield* storedText(CALENDAR_EVENT_IDS_KEY);
  const stored = raw
    ? yield* decoding(() => eventIdsFrom(raw)).pipe(
        Effect.catch(loggedAs<Record<string, string>>({}, "Calendar: stored event ids are not valid JSON", "warn")),
      )
    : {};
  return { ...stored, ...unpersistedEventIds };
});

const eventIdsSaved = (ids: Record<string, string>) =>
  storeJson(CALENDAR_EVENT_IDS_KEY, ids).pipe(
    Effect.map(() => {
      unpersistedEventIds = {};
    }),
    Effect.catch((failure) => {
      unpersistedEventIds = { ...ids };
      return logged("Calendar: could not store event ids; keeping them for this session", "warn")(failure);
    }),
  );

const EVENT_NOT_FOUND_CODES: ReadonlySet<unknown> = new Set([
  "ERR_EVENT_NOT_FOUND",
  "E_EVENT_NOT_FOUND",
]);

function isEventNotFound({ cause }: DeviceCalendarFailed): boolean {
  return isRecord(cause) && EVENT_NOT_FOUND_CODES.has(cause.code);
}

const storedCalendarEvent = (eventId: string) =>
  deviceCalendar(() => Calendar.getEventAsync(eventId)).pipe(
    Effect.map((event) => (event?.id ? event : null)),
    Effect.catchIf(isEventNotFound, () => Effect.succeed(null)),
  );

const calendarRefusesChanges = (calendarId: string) =>
  eventCalendars.pipe(
    Effect.map((calendars) => !calendars.some((calendar) => calendar.id === calendarId && calendar.allowsModifications)),
  );

const earlierEventUpdated = Effect.fnUntraced(function* (eventId: string, eventInput: ReturnType<typeof eventFields>) {
  const earlier = yield* storedCalendarEvent(eventId);
  if (earlier === null) return false;
  return yield* deviceCalendar(() => Calendar.updateEventAsync(eventId, eventInput)).pipe(
    Effect.as(true),
    Effect.catch((failure) =>
      isEventNotFound(failure)
        ? Effect.succeed(false)
        : calendarRefusesChanges(earlier.calendarId).pipe(
            Effect.flatMap((isRefused) => (isRefused ? Effect.succeed(false) : Effect.fail(failure))),
          ),
    ),
  );
});

const calendarWritesOneAtATime = createWriteChain();

const sessionWritten = Effect.fnUntraced(function* (
  session: CalendarSession,
  calendarId: string,
  eventIds: Record<string, string>,
) {
  const eventInput = yield* calendarEventInput(session);
  const key = calendarEventKey(session, calendarId);
  const existingId = eventIds[key] ?? defaultCalendarEventId(eventIds, session);
  if (existingId && (yield* earlierEventUpdated(existingId, eventInput))) return "updated" as const;
  eventIds[key] = yield* deviceCalendar(() => Calendar.createEventAsync(calendarId, eventInput));
  yield* eventIdsSaved(eventIds);
  return "created" as const;
});

const sessionsWritten = Effect.fnUntraced(function* (sessions: CalendarSession[], calendarId: string) {
  const result: CalendarWriteResult = {
    total: sessions.length,
    created: 0,
    updated: 0,
    failed: 0,
  };
  const eventIds = yield* storedEventIds;
  let firstFailure: unknown = null;

  for (const session of sessions) {
    if (!session.meet) {
      console.warn("Calendar: skipping session with no meet", session);
      result.failed += 1;
      continue;
    }

    const outcome = yield* sessionWritten(session, calendarId, eventIds).pipe(
      bugsAsFailures,
      Effect.catch((failure) => {
        console.error("Calendar: event write failed", {
          calendarId,
          sessionNumber: session.sessionNumber,
          platform: session.platform,
          error: thrownError(failure),
        });
        firstFailure ??= failure;
        return Effect.succeed("failed" as const);
      }),
    );
    result[outcome] += 1;
  }

  if (result.failed === result.total && result.total > 0) return yield* readableCalendarFailure(firstFailure);
  return result;
});

export const calendarEventsWritten = (sessions: CalendarSession[], calendarId: string) =>
  inTurn(calendarWritesOneAtATime, sessionsWritten(sessions, calendarId));

const WEIGH_IN_PREFIX = "Weigh-in Time:";

function weighInNote(session: Pick<CalendarSession, "meet" | "date" | "weighInTime">): string | null {
  if (!session.weighInTime.trim()) return null;
  return `${WEIGH_IN_PREFIX} ${formatTimeWithZone(session.weighInTime, session.meet, session.date)}`;
}

function withWeighInNote(notes: string, weighIn: string | null): string {
  const kept = notes.split("\n").filter((line) => !line.startsWith(WEIGH_IN_PREFIX));
  return [...kept, ...(weighIn ? [weighIn] : [])].join("\n");
}

function sameSessionTimes(left: SessionScheduleLookup, right: SessionScheduleLookup): boolean {
  return (
    left.fullDate === right.fullDate &&
    left.startTime === right.startTime &&
    left.weighInTime === right.weighInTime
  );
}

type MovedSession = { before: SessionScheduleLookup; after: SessionScheduleLookup };

function movedSessions(previous: Schedule, next: Schedule): Map<string, MovedSession> {
  const before = buildSessionScheduleLookup(previous);
  const moved = new Map<string, MovedSession>();
  for (const [lookupKey, after] of buildSessionScheduleLookup(next)) {
    const earlier = before.get(lookupKey);
    if (!earlier || sameSessionTimes(earlier, after)) continue;
    if (!hasCalendarTimes(earlier.fullDate, earlier.startTime)) continue;
    if (!hasCalendarTimes(after.fullDate, after.startTime)) continue;
    moved.set(lookupKey, { before: earlier, after });
  }
  return moved;
}

function trackedMeetEvents(eventIds: Record<string, string>, meet: MeetName): Map<string, string[]> {
  const marker = `|${meet}|`;
  const byLookupKey = new Map<string, string[]>();
  for (const [key, eventId] of Object.entries(eventIds)) {
    const at = key.indexOf(marker);
    if (at < 0) continue;
    const lookupKey = key.slice(at + marker.length);
    byLookupKey.set(lookupKey, [...(byLookupKey.get(lookupKey) ?? []), eventId]);
  }
  return byLookupKey;
}

function fieldsAnUpdateWouldReset(event: Calendar.Event): Partial<Calendar.Event> {
  const { title, location, allDay, availability, alarms, timeZone, endTimeZone } = event;
  if (Platform.OS === "android") {
    return { timeZone, endTimeZone, ...(alarms.length > 0 && { alarms }) };
  }
  return { title, location, allDay, availability, alarms };
}

function movedEventFields(
  event: Calendar.Event,
  meet: MeetName,
  timeZone: string,
  { before, after }: MovedSession,
): Partial<Calendar.Event> {
  const shift =
    convertZonedLocalToUTC(after.fullDate, after.startTime, timeZone).getTime() -
    convertZonedLocalToUTC(before.fullDate, before.startTime, timeZone).getTime();
  return {
    ...fieldsAnUpdateWouldReset(event),
    startDate: new Date(new Date(event.startDate).getTime() + shift),
    endDate: new Date(new Date(event.endDate).getTime() + shift),
    notes: withWeighInNote(
      event.notes ?? "",
      weighInNote({ meet, date: after.fullDate, weighInTime: after.weighInTime }),
    ),
  };
}

const eventMoved = Effect.fnUntraced(
  function* (eventId: string, meet: MeetName, timeZone: string, session: MovedSession) {
    const event = yield* deviceCalendar(() => Calendar.getEventAsync(eventId));
    if (!event?.id) return false;
    const fields = yield* Effect.try({
      try: () => movedEventFields(event, meet, timeZone, session),
      catch: (cause) => new DeviceCalendarFailed(caught(cause)),
    });
    yield* deviceCalendar(() => Calendar.updateEventAsync(eventId, fields));
    return true;
  },
  (work) =>
    work.pipe(
      bugsAsFailures,
      Effect.catch(loggedAs(false, "Calendar: could not move an event to its session's new time", "warn")),
    ),
);

const trackedEventsMoved = Effect.fnUntraced(function* (meet: MeetName, previous: Schedule, next: Schedule) {
  const moved = movedSessions(previous, next);
  if (moved.size === 0) return 0;
  const tracked = trackedMeetEvents(yield* storedEventIds, meet);
  const toMove = [...tracked].filter(([lookupKey]) => moved.has(lookupKey));
  if (toMove.length === 0) return 0;
  if (!(yield* calendarAccessGranted)) return 0;
  const timeZone = resolvedMeetTimeZone(yield* meetConfig(meet));
  if (timeZone === null) return 0;
  let count = 0;
  for (const [lookupKey, eventIds] of toMove) {
    const session = moved.get(lookupKey);
    if (!session) continue;
    for (const eventId of eventIds) {
      if (yield* eventMoved(eventId, meet, timeZone, session)) count += 1;
    }
  }
  return count;
});

export const meetEventsMoved = (meet: MeetName, previous: Schedule, next: Schedule) =>
  inTurn(calendarWritesOneAtATime, trackedEventsMoved(meet, previous, next));

export function describeCalendarWrite(
  result: CalendarWriteResult,
  { skipped = 0, calendarTitle }: { skipped?: number; calendarTitle?: string } = {},
): { type: "success" | "info" | "error"; message: string } {
  const destination = calendarTitle || "your calendar";
  const written = result.created + result.updated;
  const requested = result.total + skipped;
  const plural = (count: number) => `${count} session${count === 1 ? "" : "s"}`;

  if (written === requested) {
    if (result.created === 0) {
      return {
        type: "success",
        message: `${plural(written)} already in ${destination} ${written === 1 ? "is" : "are"} up to date.`,
      };
    }
    if (result.updated === 0) {
      return { type: "success", message: `Added ${plural(written)} to ${destination}.` };
    }
    return {
      type: "success",
      message: `Added ${plural(result.created)} to ${destination} and updated ${result.updated} already there.`,
    };
  }

  const reasons: string[] = [];
  if (skipped > 0) {
    reasons.push(`${plural(skipped)} had no schedule details.`);
  }
  if (result.failed > 0) {
    reasons.push(`${plural(result.failed)} could not be written; try again to add ${result.failed === 1 ? "it" : "them"}.`);
  }
  return {
    type: result.failed > 0 ? "error" : "info",
    message: [`Added ${written} of ${plural(requested)} to ${destination}.`, ...reasons].join(" "),
  };
}

export const defaultIosCalendarWritten = (sessions: CalendarSession[]) =>
  defaultIosCalendarId.pipe(Effect.flatMap((calendarId) => calendarEventsWritten(sessions, calendarId)));
