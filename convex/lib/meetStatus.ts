import type { Doc } from '../_generated/dataModel';
import { daysBetween, HOUR_MS, isoDateOf, sameEditionDates, YEAR_NAMED } from './dates';
import { meetLocalDate, zoneFormatter, type ZoneFormatters } from './meetData';
import { canonicalMeetDate, paddedMeetDate } from './validation';

export type MeetStatus = Doc<'meets'>['status'];

export function meetStatusOn(meet: Pick<Doc<'meets'>, 'startDate' | 'endDate'>, localToday: string): MeetStatus {
  if (paddedDate(meet.endDate) < localToday) return 'completed';
  if (paddedDate(meet.startDate) <= localToday) return 'ongoing';
  return 'upcoming';
}

export function nextMeetStatus(stored: MeetStatus | undefined, dated: MeetStatus): MeetStatus {
  return stored === 'completed' ? 'completed' : dated;
}

export type ListedEvent = { name: string; startDate: string; sourceId?: string; timeZone?: string };
export type DatedEvent = ListedEvent & { endDate: string };

export function isAnotherEvent(namesake: Pick<Doc<'meets'>, 'status' | 'startDate' | 'sourceId'>, event: ListedEvent): boolean {
  if (namesake.sourceId !== undefined && event.sourceId !== undefined) return namesake.sourceId !== event.sourceId;
  if (namesake.status !== 'completed' || YEAR_NAMED.test(event.name)) return false;
  const [held, listed] = [canonicalMeetDate(namesake.startDate), canonicalMeetDate(event.startDate)];
  return held !== null && listed !== null && !sameEditionDates(held, listed);
}

type StoredMeet = Pick<Doc<'meets'>, '_id' | '_creationTime' | 'startDate' | 'status'>;

function daysApart(meet: StoredMeet, event: ListedEvent): number {
  const [held, listed] = [canonicalMeetDate(meet.startDate), canonicalMeetDate(event.startDate)];
  return held === null || listed === null ? Number.MAX_SAFE_INTEGER : daysBetween(held, listed);
}

export function matchNearest<T extends StoredMeet>(listings: readonly { event: DatedEvent; namesakes: readonly T[] }[], instant: number): (T | null)[] {
  const formatters: ZoneFormatters = new Map();
  const nearestFirst = listings
    .flatMap(({ event, namesakes }, listing) => {
      const isUnfinished = paddedDate(event.endDate) >= todayAtMeet(instant, event.timeZone ?? '', formatters);
      return namesakes.map((meet) => {
        const days = daysApart(meet, event);
        return { listing, meet, days, finishedEarlier: isUnfinished && meet.status === 'completed' && days > 0 ? 1 : 0 };
      });
    })
    .sort((a, b) => a.finishedEarlier - b.finishedEarlier || a.days - b.days || a.meet._creationTime - b.meet._creationTime);
  const matches: (T | null)[] = listings.map(() => null);
  const claimed = new Set<Doc<'meets'>['_id']>();
  for (const { listing, meet } of nearestFirst) {
    if (matches[listing] !== null || claimed.has(meet._id)) continue;
    matches[listing] = meet;
    claimed.add(meet._id);
  }
  return matches;
}

export function paddedDate(date: string): string {
  return paddedMeetDate(date) ?? date;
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

const ANYWHERE_ON_EARTH_OFFSET_MS = 12 * HOUR_MS;

export function earliestLocalDate(instant: number): string {
  return isoDateOf(instant - ANYWHERE_ON_EARTH_OFFSET_MS);
}
