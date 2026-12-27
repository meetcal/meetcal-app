import { promising } from '@/test-support/promising';
import { calendarEventsWritten, defaultIosCalendarWritten, meetEventsMoved, preferredCalendar, preferredCalendarSaved, writableCalendars } from '@/utils/calendar';

export const createCalendarEventsToCalendar = promising(calendarEventsWritten);
export const addToDefaultIosCalendar = promising(defaultIosCalendarWritten);
export const refreshCalendarEvents = promising(meetEventsMoved);
export const resolvePreferredAndroidCalendar = promising(() => preferredCalendar);
export const setPreferredAndroidCalendarId = promising(preferredCalendarSaved);
export const getWritableCalendars = promising(() => writableCalendars);
