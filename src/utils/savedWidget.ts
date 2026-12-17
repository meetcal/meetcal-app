import { NativeModules } from 'react-native';
import type { SavedSession } from '@/lib/saved-sessions-store';
import { MeetName } from '@/data/types/meet';
import { createSessionDetailsDeepLink } from '@/utils/deepLinks';
import { convertZonedLocalToUTC, parseClockTime } from '@/utils/timezone';
import type { SavedWidgetRow } from '@/utils/widgetContract';
import { devLog } from '@/lib/logger';

let hasLoggedMissingWidgetModule = false;

export const MAX_WIDGET_SESSIONS = 100;

const LATEST_ZONE_ON_EARTH = 'Etc/GMT+12';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MISSING_DATE_SORT_KEY = '\uffff';

function clockMinutes(time: string | undefined): number {
  if (!time) return Number.POSITIVE_INFINITY;
  try {
    const { hour, minute } = parseClockTime(time);
    return hour * 60 + minute;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function isFullyTimed(session: SavedSession): boolean {
  return ISO_DATE.test(session.date ?? '') && Number.isFinite(clockMinutes(session.startTime));
}

function compareWidgetSessions(a: SavedSession, b: SavedSession): number {
  const aTimed = isFullyTimed(a);
  const bTimed = isFullyTimed(b);
  if (aTimed !== bTimed) return aTimed ? -1 : 1;
  const aDate = a.date || MISSING_DATE_SORT_KEY;
  const bDate = b.date || MISSING_DATE_SORT_KEY;
  if (aDate !== bDate) return aDate < bDate ? -1 : 1;
  const aMinutes = clockMinutes(a.startTime);
  const bMinutes = clockMinutes(b.startTime);
  if (aMinutes !== bMinutes) return aMinutes < bMinutes ? -1 : 1;
  if (a.sessionNumber !== b.sessionNumber) return a.sessionNumber - b.sessionNumber;
  return (a.platform ?? '').localeCompare(b.platform ?? '');
}

export function capWidgetSessions(sessions: SavedSession[]): SavedSession[] {
  return [...sessions].sort(compareWidgetSessions).slice(0, MAX_WIDGET_SESSIONS);
}

function resolveWidgetTimeZone(timeZone: string | null): string | null {
  if (!timeZone) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    console.warn('[Widget] Unknown time zone; start instants read at the latest zone on Earth', timeZone);
    return null;
  }
}

const DAY_LABEL_FORMATTER = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

export function formatWidgetDayLabel(date: string | undefined): string | undefined {
  const match = date ? ISO_DATE.exec(date) : null;
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth) return undefined;
  return DAY_LABEL_FORMATTER.format(Date.UTC(year, month - 1, day));
}

export function widgetSessionStartAtMs(
  session: Pick<SavedSession, 'date' | 'startTime'>,
  timeZone: string | null,
): number | undefined {
  if (!timeZone || !session.date || !session.startTime) return undefined;
  try {
    return convertZonedLocalToUTC(session.date, session.startTime, timeZone).getTime();
  } catch {
    return undefined;
  }
}

export function buildSavedWidgetRows(
  sessions: SavedSession[],
  eventTimezone: string | null,
): SavedWidgetRow[] {
  const tz = resolveWidgetTimeZone(eventTimezone);
  const startZone = tz ?? LATEST_ZONE_ON_EARTH;
  return capWidgetSessions(sessions).map(session => {
    const row: SavedWidgetRow = {
      id: session.id,
      meet: session.meet,
      platform: session.platform,
      session_number: session.sessionNumber,
      start_time: session.startTime,
      weigh_in_time: session.weighInTime,
      weight_class: session.weightClass,
      date: session.date,
      url: createSessionDetailsDeepLink({
        id: session.id,
        meet: session.meet,
        sessionNumber: session.sessionNumber,
        platform: session.platform,
        weightClass: session.weightClass,
        startTime: session.startTime,
        weighInTime: session.weighInTime,
        date: session.date,
      }),
    };
    const startAtMs = widgetSessionStartAtMs(session, startZone);
    if (startAtMs !== undefined) row.start_at_ms = startAtMs;
    const dayLabel = formatWidgetDayLabel(session.date);
    if (dayLabel) row.day_label = dayLabel;
    if (tz) row.time_zone = tz;
    return row;
  });
}

export const syncSavedWidget = (
  selectedMeet: MeetName | null,
  sessions: SavedSession[],
  eventTimezone: string | null = null,
) => {
  const module = NativeModules.SavedWidget;
  if (!module?.updateSavedWidget) {
    if (!hasLoggedMissingWidgetModule) {
      devLog('[Widget] Native module not available');
      hasLoggedMissingWidgetModule = true;
    }
    return;
  }

  const widgetSessions = selectedMeet
    ? buildSavedWidgetRows(
        sessions.filter(session => session.meet === selectedMeet),
        eventTimezone,
      )
    : [];

  devLog(
    `[Widget] Syncing: meet="${selectedMeet}", sessions=${widgetSessions.length}`,
  );

  try {
    module.updateSavedWidget(selectedMeet ?? '', JSON.stringify(widgetSessions));
  } catch (error) {
    console.warn('SavedWidget update failed', error);
  }
};

export const clearSavedWidget = () => {
  const module = NativeModules.SavedWidget;
  if (!module?.clearSavedWidget) return;

  try {
    module.clearSavedWidget();
  } catch (error) {
    console.warn('SavedWidget clear failed', error);
  }
};
