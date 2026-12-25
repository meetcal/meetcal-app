import { groupOf } from './json';
import type { Doc } from '../_generated/dataModel';
import { isoDateOf } from './dates';
import { meetLocalDate, zoneFormatter, type ZoneFormatters } from './meetData';

export type MeetStatus = Doc<'meets'>['status'];

export function meetStatusOn(meet: Pick<Doc<'meets'>, 'startDate' | 'endDate'>, localToday: string): MeetStatus {
  if (paddedDate(meet.endDate) < localToday) return 'completed';
  if (paddedDate(meet.startDate) <= localToday) return 'ongoing';
  return 'upcoming';
}

export function nextMeetStatus(stored: MeetStatus | undefined, dated: MeetStatus): MeetStatus {
  return stored === 'completed' ? 'completed' : dated;
}

export function paddedDate(date: string): string {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(date);
  return match ? `${groupOf(match, 1)}-${groupOf(match, 2).padStart(2, '0')}-${groupOf(match, 3).padStart(2, '0')}` : date;
}

export function meetStatusAt(
  meet: Pick<Doc<'meets'>, 'startDate' | 'endDate'> & { timeZone?: string },
  instant: number,
  formatters: ZoneFormatters = new Map(),
): MeetStatus {
  return meetStatusOn(meet, todayAtMeet(instant, meet.timeZone ?? '', formatters));
}

export function todayAtMeet(instant: number, timeZone: string, formatters: ZoneFormatters = new Map()): string {
  return zoneFormatter(timeZone, formatters) ? meetLocalDate(instant, timeZone, formatters) : earliestLocalDate(instant);
}

const ANYWHERE_ON_EARTH_OFFSET_MS = 12 * 60 * 60 * 1000;

export function earliestLocalDate(instant: number): string {
  return isoDateOf(instant - ANYWHERE_ON_EARTH_OFFSET_MS);
}
