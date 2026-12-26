import { NativeModules } from 'react-native';
import { platformColor } from '@/constants/Colors';
import type { SavedSession } from '@/lib/saved-sessions-store';
import { MeetName } from '@/data/types/meet';
import { createSessionDetailsDeepLink } from '@/utils/deepLinks';
import { clockMinutes, parseMeetCalendarDay, sessionStartMs } from '@/utils/timezone';
import type { SavedSessionRow, SavedWidgetRow } from '@/utils/widgetContract';
import { devLog } from '@/lib/logger';

let hasLoggedMissingWidgetModule = false;

export const MAX_WIDGET_SESSIONS = 100;

const LATEST_ZONE_ON_EARTH = 'Etc/GMT+12';

const MISSING_DATE_SORT_KEY = '\uffff';

function isFullyTimed(session: SavedSession): boolean {
  return parseMeetCalendarDay(session.date) !== null && clockMinutes(session.startTime) !== null;
}

function compareWidgetSessions(a: SavedSession, b: SavedSession): number {
  const aTimed = isFullyTimed(a);
  const bTimed = isFullyTimed(b);
  if (aTimed !== bTimed) return aTimed ? -1 : 1;
  const aDate = a.date || MISSING_DATE_SORT_KEY;
  const bDate = b.date || MISSING_DATE_SORT_KEY;
  if (aDate !== bDate) return aDate < bDate ? -1 : 1;
  const aMinutes = clockMinutes(a.startTime) ?? Number.POSITIVE_INFINITY;
  const bMinutes = clockMinutes(b.startTime) ?? Number.POSITIVE_INFINITY;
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
  const calendarDay = parseMeetCalendarDay(date);
  if (!calendarDay) return undefined;
  return DAY_LABEL_FORMATTER.format(Date.UTC(calendarDay.year, calendarDay.month - 1, calendarDay.day));
}

export function savedSessionRows(eventTimezone: string | null) {
  const tz = resolveWidgetTimeZone(eventTimezone);
  const startZone = tz ?? LATEST_ZONE_ON_EARTH;
  function rowFor(session: SavedSession): SavedSessionRow {
    const row: SavedSessionRow = {
      platform: session.platform,
      session_number: session.sessionNumber,
      start_time: session.startTime,
      weigh_in_time: session.weighInTime,
      weight_class: session.weightClass,
      date: session.date,
    };
    const startAtMs = sessionStartMs(session, startZone);
    if (startAtMs !== null) row.start_at_ms = startAtMs;
    const dayLabel = formatWidgetDayLabel(session.date);
    if (dayLabel) row.day_label = dayLabel;
    return row;
  }
  return { tz, rowFor };
}

export function buildSavedWidgetRows(
  sessions: SavedSession[],
  eventTimezone: string | null,
): SavedWidgetRow[] {
  const { tz, rowFor } = savedSessionRows(eventTimezone);
  return capWidgetSessions(sessions).map(session => {
    const row: SavedWidgetRow = {
      ...rowFor(session),
      id: session.id,
      meet: session.meet,
      platformColor: platformColor(session.platform),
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
