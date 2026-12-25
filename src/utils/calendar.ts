import { isRecord } from "@/lib/is-record";
import { createWriteChain } from '@/lib/data/write-chain';
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Calendar from "expo-calendar/legacy";
import { Platform } from "react-native";
import { MeetName } from "@/data/types/meet";
import {
  formatTimeWithZone,
  getMeetConfig,
  getMeetVenueLocation,
} from "@/data/meets/config";
import { devLog } from "@/lib/logger";
import { createSessionDetailsDeepLink } from "@/utils/deepLinks";
import { convertZonedLocalToUTC, resolvedMeetTimeZone } from "@/utils/timezone";
import { makeLookupKey } from "@/utils/session";
import { hasCalendarTimes } from "@/lib/calendar-export";
import { buildSessionScheduleLookup } from "@/lib/saved-schedule-lookup";
import type { SessionScheduleLookup } from "@/types/saved";
import type { Schedule } from "@/types/schedule";

export async function requestCalendarPermissions(): Promise<boolean> {
  const currentPermissions = await Calendar.getCalendarPermissionsAsync();
  if (currentPermissions.status === "granted") {
    return true;
  }

  const { status } = await Calendar.requestCalendarPermissionsAsync();
  return status === "granted";
}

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

async function getIosDefaultCalendarId(): Promise<string> {
  try {
    const calendar = await Calendar.getDefaultCalendarAsync();
    if (calendar?.id) {
      return calendar.id;
    }
  } catch (error) {
    console.warn("Calendar: failed to load default iOS calendar", error);
  }

  const calendars = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
  const fallback = calendars.find((calendar) => calendar.allowsModifications);
  if (!fallback) {
    throw new Error("no_calendar");
  }

  return fallback.id;
}

async function buildCalendarEventInput(session: CalendarSession) {
  const meetConfig = await getMeetConfig(session.meet);
  const timeZone = resolvedMeetTimeZone(meetConfig);
  if (timeZone === null) throw new Error("unknown_meet_time_zone");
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

class CalendarError extends Error {
  override name = "CalendarError";
}

export function mapCalendarError(error: unknown): CalendarError {
  if (error instanceof CalendarError) return error;

  if (error instanceof Error && error.message === "unknown_meet_time_zone") {
    return new CalendarError(
      "This meet's time zone isn't known yet, so its sessions can't be added to your calendar. Try again later.",
    );
  }

  if (error instanceof Error && error.message === "no_calendar") {
    return new CalendarError(
      "No suitable calendar found. Please make sure you have at least one calendar set up on your device.",
    );
  }

  if (
    error instanceof Error &&
    error.message === "no_preferred_android_calendar"
  ) {
    return new CalendarError(
      "Choose a default calendar on this device before adding sessions.",
    );
  }

  const errorMessage = Platform.select({
    ios: "Could not add events to calendar. Please try again.",
    android:
      "Could not add events to calendar. Please make sure you have a calendar account configured and try again.",
    default: "Could not add events to calendar. Please try again.",
  });

  if (error instanceof Error) {
    console.error("Calendar operation failed:", error);
  }
  return new CalendarError(errorMessage ?? "Could not add events to calendar. Please try again.");
}

export async function getWritableCalendars(): Promise<CalendarDestination[]> {
  const calendars = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);

  if (Platform.OS !== "android") {
    return calendars
      .filter((calendar) => calendar.allowsModifications)
      .map(toCalendarDestination);
  }

  return calendars
    .filter(isWritableAndroidCalendar)
    .sort(compareAndroidCalendars)
    .map(toCalendarDestination);
}

export async function getPreferredAndroidCalendarId(): Promise<string | null> {
  if (Platform.OS !== "android") {
    return null;
  }

  const value = await AsyncStorage.getItem(PREFERRED_ANDROID_CALENDAR_ID_KEY);
  return value || null;
}

export async function setPreferredAndroidCalendarId(
  calendarId: string,
): Promise<void> {
  if (Platform.OS !== "android") {
    return;
  }

  await AsyncStorage.setItem(PREFERRED_ANDROID_CALENDAR_ID_KEY, calendarId);
}

export async function clearPreferredAndroidCalendarId(): Promise<void> {
  if (Platform.OS !== "android") {
    return;
  }

  await AsyncStorage.removeItem(PREFERRED_ANDROID_CALENDAR_ID_KEY);
}

export async function resolvePreferredAndroidCalendar(): Promise<CalendarDestination | null> {
  if (Platform.OS !== "android") {
    return null;
  }

  const [preferredCalendarId, calendars] = await Promise.all([
    getPreferredAndroidCalendarId(),
    getWritableCalendars(),
  ]);

  if (!preferredCalendarId) {
    return null;
  }

  const selectedCalendar =
    calendars.find((calendar) => calendar.id === preferredCalendarId) ?? null;

  if (!selectedCalendar) {
    console.warn(
      "Calendar: stored Android calendar no longer available, clearing preference",
      { preferredCalendarId },
    );
    await clearPreferredAndroidCalendarId();
  }

  return selectedCalendar;
}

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

function parseCalendarEventIds(raw: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const ids: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" && value) ids[key] = value;
    }
    return ids;
  } catch (error) {
    console.warn("Calendar: stored event ids are not valid JSON", error);
    return {};
  }
}

async function readCalendarEventIds(): Promise<Record<string, string>> {
  const raw = await AsyncStorage.getItem(CALENDAR_EVENT_IDS_KEY);
  return { ...(raw ? parseCalendarEventIds(raw) : {}), ...unpersistedEventIds };
}

async function writeCalendarEventIds(ids: Record<string, string>): Promise<void> {
  try {
    await AsyncStorage.setItem(CALENDAR_EVENT_IDS_KEY, JSON.stringify(ids));
    unpersistedEventIds = {};
  } catch (error) {
    unpersistedEventIds = { ...ids };
    console.warn("Calendar: could not store event ids; keeping them for this session", error);
  }
}

const EVENT_NOT_FOUND_CODES: ReadonlySet<unknown> = new Set([
  "ERR_EVENT_NOT_FOUND",
  "E_EVENT_NOT_FOUND",
]);

function isEventNotFound(error: unknown): boolean {
  return isRecord(error) && EVENT_NOT_FOUND_CODES.has(error.code);
}

async function storedCalendarEvent(eventId: string): Promise<Calendar.Event | null> {
  try {
    const event = await Calendar.getEventAsync(eventId);
    return event?.id ? event : null;
  } catch (error) {
    if (isEventNotFound(error)) return null;
    throw error;
  }
}

async function calendarRefusesChanges(calendarId: string): Promise<boolean> {
  const calendars = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
  return !calendars.some((calendar) => calendar.id === calendarId && calendar.allowsModifications);
}

async function updateEarlierEvent(
  eventId: string,
  eventInput: Awaited<ReturnType<typeof buildCalendarEventInput>>,
): Promise<boolean> {
  const earlier = await storedCalendarEvent(eventId);
  if (earlier === null) return false;
  try {
    await Calendar.updateEventAsync(eventId, eventInput);
    return true;
  } catch (error) {
    if (isEventNotFound(error) || (await calendarRefusesChanges(earlier.calendarId))) return false;
    throw error;
  }
}

const calendarWritesOneAtATime = createWriteChain();

export function createCalendarEventsToCalendar(
  sessions: CalendarSession[],
  calendarId: string,
): Promise<CalendarWriteResult> {
  return calendarWritesOneAtATime(() => writeCalendarEvents(sessions, calendarId));
}

async function writeCalendarEvents(
  sessions: CalendarSession[],
  calendarId: string,
): Promise<CalendarWriteResult> {
  const result: CalendarWriteResult = {
    total: sessions.length,
    created: 0,
    updated: 0,
    failed: 0,
  };
  const eventIds = await readCalendarEventIds();
  let firstError: unknown = null;

  for (const session of sessions) {
    if (!session.meet) {
      console.warn("Calendar: skipping session with no meet", session);
      result.failed += 1;
      continue;
    }

    try {
      const eventInput = await buildCalendarEventInput(session);
      const key = calendarEventKey(session, calendarId);
      const existingId = eventIds[key] ?? defaultCalendarEventId(eventIds, session);
      if (existingId && (await updateEarlierEvent(existingId, eventInput))) {
        result.updated += 1;
      } else {
        eventIds[key] = await Calendar.createEventAsync(calendarId, eventInput);
        await writeCalendarEventIds(eventIds);
        result.created += 1;
      }
    } catch (error) {
      console.error("Calendar: event write failed", {
        calendarId,
        sessionNumber: session.sessionNumber,
        platform: session.platform,
        error,
      });
      firstError ??= error;
      result.failed += 1;
    }
  }

  if (result.failed === result.total && result.total > 0) {
    throw mapCalendarError(firstError);
  }
  return result;
}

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

async function moveEvent(
  eventId: string,
  meet: MeetName,
  timeZone: string,
  { before, after }: MovedSession,
): Promise<boolean> {
  const event = await Calendar.getEventAsync(eventId);
  if (!event?.id) return false;
  const shift =
    convertZonedLocalToUTC(after.fullDate, after.startTime, timeZone).getTime() -
    convertZonedLocalToUTC(before.fullDate, before.startTime, timeZone).getTime();
  await Calendar.updateEventAsync(eventId, {
    ...fieldsAnUpdateWouldReset(event),
    startDate: new Date(new Date(event.startDate).getTime() + shift),
    endDate: new Date(new Date(event.endDate).getTime() + shift),
    notes: withWeighInNote(
      event.notes ?? "",
      weighInNote({ meet, date: after.fullDate, weighInTime: after.weighInTime }),
    ),
  });
  return true;
}

async function refreshMeetEvents(meet: MeetName, previous: Schedule, next: Schedule): Promise<number> {
  const moved = movedSessions(previous, next);
  if (moved.size === 0) return 0;
  const tracked = trackedMeetEvents(await readCalendarEventIds(), meet);
  const toMove = [...tracked].filter(([lookupKey]) => moved.has(lookupKey));
  if (toMove.length === 0) return 0;
  const permission = await Calendar.getCalendarPermissionsAsync();
  if (permission.status !== "granted") return 0;
  const timeZone = resolvedMeetTimeZone(await getMeetConfig(meet));
  if (timeZone === null) return 0;
  let count = 0;
  for (const [lookupKey, eventIds] of toMove) {
    const session = moved.get(lookupKey);
    if (!session) continue;
    for (const eventId of eventIds) {
      try {
        if (await moveEvent(eventId, meet, timeZone, session)) count += 1;
      } catch (error) {
        console.warn("Calendar: could not move an event to its session's new time", error);
      }
    }
  }
  return count;
}

export function refreshCalendarEvents(
  meet: MeetName,
  previous: Schedule,
  next: Schedule,
): Promise<number> {
  return calendarWritesOneAtATime(() => refreshMeetEvents(meet, previous, next));
}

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

export async function createCalendarEvents(
  sessions: CalendarSession[],
  calendarId?: string,
): Promise<CalendarWriteResult> {
  try {
    if (Platform.OS === "ios") {
      const iosCalendarId = await getIosDefaultCalendarId();
      return await createCalendarEventsToCalendar(sessions, iosCalendarId);
    }

    const resolvedCalendarId =
      calendarId ?? (await resolvePreferredAndroidCalendar())?.id;

    if (!resolvedCalendarId) {
      throw new Error("no_preferred_android_calendar");
    }

    devLog("Calendar: writing Android events to selected calendar", {
      calendarId: resolvedCalendarId,
      sessionCount: sessions.length,
    });

    return await createCalendarEventsToCalendar(sessions, resolvedCalendarId);
  } catch (error) {
    console.error("Calendar: createCalendarEvents failed", error);
    throw mapCalendarError(error);
  }
}
