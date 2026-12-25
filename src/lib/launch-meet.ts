import type { Meet } from '@/data/types/meet';
import {
  getAnywhereOnEarthDate,
  getCalendarDateInTimeZone,
  toMeetCalendarDate,
} from '@/utils/dateTime';
import { resolvedMeetTimeZone } from '@/utils/timezone';
import { jsonEqual } from '@/lib/data/mutable-resource';
import { parseStoredMeetNamed } from '@/lib/stored-meet';

type CompletionSource = Pick<Meet, 'status' | 'dates' | 'time' | 'timeZoneUnknown'>;

export function isMeetCompleted(meet: CompletionSource, now: Date): boolean {
  if (meet.status === 'completed') return true;
  const end = toMeetCalendarDate(meet.dates?.end) || toMeetCalendarDate(meet.dates?.start);
  if (!end) return false;
  const zone = resolvedMeetTimeZone(meet);
  const today = zone ? getCalendarDateInTimeZone(zone, now) : getAnywhereOnEarthDate(now);
  return end < today;
}

export function chooseLaunchMeet(
  meets: readonly Meet[],
  stored: string | null,
  now: Date,
): Meet | null {
  const storedMeet = stored ? meets.find((meet) => meet.name === stored) : undefined;
  if (storedMeet && !isMeetCompleted(storedMeet, now)) return storedMeet;
  return meets.find((meet) => !isMeetCompleted(meet, now)) ?? storedMeet ?? meets[0] ?? null;
}

export type LaunchDecision = {
  select: Meet | null;
  persistDetails: Meet | null;
  clearStored: boolean;
};

export type FirstListDecision = {
  select: Meet | null;
  lookUpStoredMeet: string | null;
  persistDetails: Meet | null;
};

function correctedDetails(listed: Meet, storedDetailsRaw: string | null): Meet | null {
  const persisted = parseStoredMeetNamed(storedDetailsRaw, listed.name);
  return persisted && !jsonEqual(listed, persisted) ? listed : null;
}

export function decideFromFirstList(input: {
  meets: readonly Meet[];
  fromCache: boolean;
  stored: string | null;
  storedDetailsRaw: string | null;
  now: Date;
}): FirstListDecision {
  const { meets, stored } = input;
  if (stored && !meets.some((meet) => meet.name === stored)) {
    return { select: null, lookUpStoredMeet: stored, persistDetails: null };
  }
  const select = chooseLaunchMeet(meets, stored, input.now);
  return {
    select,
    lookUpStoredMeet: null,
    persistDetails: select && !input.fromCache ? correctedDetails(select, input.storedDetailsRaw) : null,
  };
}

export function decideAfterStoredMeetLookup(input: {
  stored: string;
  found: Meet | null;
  lookupFailed: boolean;
  meets: readonly Meet[];
  now: Date;
}): LaunchDecision {
  const { found, lookupFailed, meets, now } = input;
  const passedOver =
    found !== null &&
    isMeetCompleted(found, now) &&
    (!lookupFailed || meets.some((meet) => !isMeetCompleted(meet, now)));
  if (found && !passedOver) {
    return { select: found, persistDetails: found, clearStored: false };
  }
  return {
    select: chooseLaunchMeet(meets, lookupFailed ? input.stored : null, now),
    persistDetails: null,
    clearStored: !lookupFailed,
  };
}

export function decideBeforeAnyList(found: Meet | null, now: Date): LaunchDecision | null {
  if (!found || isMeetCompleted(found, now)) return null;
  return { select: found, persistDetails: found, clearStored: false };
}

export type FreshListDecision =
  | { kind: 'keepShownMeet' }
  | { kind: 'lookUpShownMeet' }
  | { kind: 'listed'; newDetails: Meet | null; persistDetails: Meet | null };

export function decideAfterFreshList(input: {
  freshMeets: readonly Meet[];
  shown: Meet;
  launchedFromCachedList: boolean;
  storedDetailsRaw: string | null;
}): FreshListDecision {
  const { freshMeets, shown } = input;
  const listed = freshMeets.find((meet) => meet.name === shown.name);
  if (!listed) return { kind: input.launchedFromCachedList ? 'lookUpShownMeet' : 'keepShownMeet' };
  return {
    kind: 'listed',
    newDetails: jsonEqual(listed, shown) ? null : listed,
    persistDetails: correctedDetails(listed, input.storedDetailsRaw),
  };
}

export function decideAfterShownMeetLookup(input: {
  found: Meet | null;
  freshMeets: readonly Meet[];
  now: Date;
}): LaunchDecision {
  const { found, freshMeets, now } = input;
  if (found && !isMeetCompleted(found, now)) {
    return { select: found, persistDetails: found, clearStored: false };
  }
  return { select: chooseLaunchMeet(freshMeets, null, now), persistDetails: null, clearStored: true };
}
