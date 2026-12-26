import type { Doc } from '../_generated/dataModel';
import { isoDateOf, isoDaysAfter } from './dates';
import { isPlaceholderMeet, type SessionRow, type ZoneFormatters } from './meetData';
import { todayAtMeet } from './meetStatus';
import { memberIdNamesLifter } from './memberIds';
import { normalizeName } from './names';
import { compareBytes } from './sort';

export const UPCOMING_ENTRY_MAX_DAYS = 14;

export const UPCOMING_ENTRY_MEETS_MAX = 60;

const LARGEST_UTC_OFFSET_MS = 14 * 60 * 60 * 1000;

export type UpcomingEntry = {
  meet: string;
  meet_id: string;
  start_date: string;
  end_date: string;
  time_zone: string;
  name: string;
  member_id: string;
  weight_class: string;
  session_number: number | null;
  session_platform: string | null;
  date: string | null;
  weigh_in_time: string | null;
  start_time: string | null;
};

export type EntrantIdentity = { lifter?: string; nameKeys: ReadonlySet<string>; memberships: ReadonlySet<string>; registeredMeets: ReadonlySet<string> };

export function latestStartWithin(now: number, days: number): string {
  return isoDaysAfter(isoDateOf(now + LARGEST_UTC_OFFSET_MS), days);
}

export function meetsStartingWithin(meets: readonly Doc<'meets'>[], now: number, days: number): Doc<'meets'>[] {
  const formatters: ZoneFormatters = new Map();
  const within = meets.filter((meet) => {
    if (isPlaceholderMeet(meet)) return false;
    const today = todayAtMeet(now, meet.timeZone, formatters);
    return meet.endDate >= today && meet.startDate <= isoDaysAfter(today, days);
  });
  if (within.length > UPCOMING_ENTRY_MEETS_MAX) {
    throw new Error(`more than ${UPCOMING_ENTRY_MEETS_MAX} meets start within ${days} days: upcomingEntry reads each roster; raise UPCOMING_ENTRY_MEETS_MAX or page it`);
  }
  return within;
}

export function entrantIdentity(name: string, lifterNameKeys: readonly string[], lifterMemberships: readonly string[], registeredMeets: readonly string[], lifter?: string): EntrantIdentity {
  return { lifter, nameKeys: new Set([normalizeName(name), ...lifterNameKeys]), memberships: new Set(lifterMemberships), registeredMeets: new Set(registeredMeets) };
}

export function isEntrant(identity: EntrantIdentity, row: Pick<SessionRow, 'name' | 'member_id'>): boolean {
  return identity.nameKeys.has(normalizeName(row.name)) || (identity.memberships.has(row.member_id) && memberIdNamesLifter({ memberId: row.member_id, name: row.name }, identity.nameKeys));
}

export function upcomingEntryOf(meet: Doc<'meets'>, row: SessionRow): UpcomingEntry {
  return {
    meet: meet.name,
    meet_id: meet._id,
    start_date: meet.startDate,
    end_date: meet.endDate,
    time_zone: meet.timeZone,
    name: row.name,
    member_id: row.member_id,
    weight_class: row.weight_class,
    session_number: row.session_number,
    session_platform: row.session_platform,
    date: row.date,
    weigh_in_time: row.weigh_in_time,
    start_time: row.start_time,
  };
}

function compareMissingLast(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return compareBytes(a, b);
}

export function compareUpcomingEntries(a: UpcomingEntry, b: UpcomingEntry): number {
  return (
    compareBytes(a.start_date, b.start_date) ||
    compareBytes(a.meet, b.meet) ||
    compareMissingLast(a.date, b.date) ||
    compareMissingLast(a.start_time, b.start_time) ||
    compareBytes(a.name, b.name)
  );
}
