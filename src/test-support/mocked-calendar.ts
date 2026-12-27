import type { CalendarDestination, CalendarSession, CalendarWriteResult } from '@/utils/calendar';
import { attempting } from '@/lib/effects';
import type { Schedule } from '@/types/schedule';

const wroteOne: CalendarWriteResult = { total: 1, created: 1, updated: 0, failed: 0 };

export const mockCalendarAccess = jest.fn<Promise<boolean>, []>(async () => true);
export const mockWritableCalendars = jest.fn<Promise<CalendarDestination[]>, []>(async () => []);
export const mockPreferredCalendar = jest.fn<Promise<CalendarDestination | null>, []>(async () => null);
export const mockPreferredCalendarSaved = jest.fn<Promise<void>, [string]>(async () => {});
export const mockPreferredCalendarCleared = jest.fn<Promise<void>, []>(async () => {});
export const mockCalendarEventsWritten = jest.fn<Promise<CalendarWriteResult>, [CalendarSession[], string]>(async () => wroteOne);
export const mockDefaultIosCalendarWritten = jest.fn<Promise<CalendarWriteResult>, [CalendarSession[]]>(async () => wroteOne);
export const mockMeetEventsMoved = jest.fn<Promise<number>, [string, Schedule, Schedule]>(async () => 0);

export const mockedCalendar = () => ({
  ...jest.requireActual<typeof import('@/utils/calendar')>('@/utils/calendar'),
  calendarAccess: attempting(() => mockCalendarAccess()),
  writableCalendars: attempting(() => mockWritableCalendars()),
  preferredCalendar: attempting(() => mockPreferredCalendar()),
  preferredCalendarSaved: (calendarId: string) => attempting(() => mockPreferredCalendarSaved(calendarId)),
  preferredCalendarCleared: attempting(() => mockPreferredCalendarCleared()),
  calendarEventsWritten: (sessions: CalendarSession[], calendarId: string) => attempting(() => mockCalendarEventsWritten(sessions, calendarId)),
  defaultIosCalendarWritten: (sessions: CalendarSession[]) => attempting(() => mockDefaultIosCalendarWritten(sessions)),
  meetEventsMoved: (meet: string, previous: Schedule, next: Schedule) => attempting(() => mockMeetEventsMoved(meet, previous, next)),
});
