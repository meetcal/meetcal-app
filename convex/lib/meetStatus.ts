import type { Doc } from '../_generated/dataModel';
import { HOUR_MS, isoDateOf } from './dates';
import { meetLocalDate, zoneFormatter, type ZoneFormatters } from './meetData';
import { canonicalMeetDate } from './validation';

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
  return canonicalMeetDate(date) ?? date;
}

export function meetStatusAt(
  meet: Pick<Doc<'meets'>, 'startDate' | 'endDate'> & { timeZone?: string },
  instant: number,
  formatters: ZoneFormatters = new Map(),
): MeetStatus {
  const zone = meet.timeZone ?? '';
  const today = zoneFormatter(zone, formatters) ? meetLocalDate(instant, zone, formatters) : earliestLocalDate(instant);
  return meetStatusOn(meet, today);
}

const ANYWHERE_ON_EARTH_OFFSET_MS = 12 * HOUR_MS;

export function earliestLocalDate(instant: number): string {
  return isoDateOf(instant - ANYWHERE_ON_EARTH_OFFSET_MS);
}
