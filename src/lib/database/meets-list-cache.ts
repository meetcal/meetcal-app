import * as Effect from 'effect/Effect';

import type { Meet } from '@/data/types/meet';
import { decoding, loggedAs, storedText, storeJson } from '@/lib/device-storage';
import { toMeetCalendarDate } from '@/utils/dateTime';
import { isValidTimeZone } from '@/utils/timezone';
import { latestListedEnd } from './pending-download-dates';

export const MEETS_LIST_CACHE_KEY = '@meets_list_cache_v1';

function isCachedMeet(value: unknown): value is Meet {
  if (!value || typeof value !== 'object') return false;
  const meet = value as Partial<Meet>;
  return (
    typeof meet.name === 'string' &&
    meet.name.length > 0 &&
    typeof meet.dates === 'object' &&
    meet.dates !== null &&
    typeof meet.dates.start === 'string' &&
    typeof meet.dates.end === 'string' &&
    typeof meet.time === 'object' &&
    meet.time !== null &&
    isValidTimeZone(meet.time.timeZoneIdentifier)
  );
}

function parseCachedMeets(cached: string | null) {
  const parsed: unknown = cached === null ? [] : JSON.parse(cached);
  if (!Array.isArray(parsed)) return null;
  const meets = parsed.filter(isCachedMeet);
  return { meets, complete: meets.length === parsed.length };
}

const readList = storedText(MEETS_LIST_CACHE_KEY).pipe(
  Effect.flatMap((cached) => decoding(() => parseCachedMeets(cached))),
  Effect.catchTag('StoredUnreadable', loggedAs(null, 'Error parsing cached meets list:')),
);

export const cachedMeets = readList.pipe(
  Effect.map((list) => list?.meets ?? []),
  Effect.catch(loggedAs<Meet[]>([], 'Error reading cached meets list:')),
);

const endDatesOf = (meets: readonly Meet[]) => new Map(meets.map(({ name, dates }) => [name, dates.end]));

export type CurrentMeets = () => readonly Meet[] | null;
export type CurrentEndDates = () => ReadonlyMap<string, string> | null;

export function liveEndDates(currentMeets?: CurrentMeets): CurrentEndDates {
  let previous: readonly Meet[] | undefined;
  let dates: ReadonlyMap<string, string> | null = null;
  return () => {
    const meets = currentMeets?.();
    if (meets?.length && meets !== previous) {
      previous = meets;
      dates = endDatesOf(meets);
    }
    return dates;
  };
}

export const listedEndDates = readList.pipe(Effect.map((list) => list?.complete ? endDatesOf(list.meets) : null));

export type SavedEndDate = { endDate?: string; endDateReconciled?: boolean };

export const downloadDates = Effect.fnUntraced(function* (
  downloads: readonly (SavedEndDate & { meet: string })[],
  currentMeets?: CurrentMeets,
) {
  const live = liveEndDates(currentMeets);
  const initial = live();
  const covered = downloads.every(({ meet }) => initial?.has(meet));
  const cached = covered ? new Map<string, string>() : yield* listedEndDates;
  const known = new Map(initial);
  for (const { meet, endDateReconciled } of downloads) {
    if (known.has(meet)) continue;
    const observed = latestListedEnd(meet, initial) ?? (endDateReconciled === false ? '' : undefined);
    if (observed === undefined) continue;
    known.set(meet, observed);
    cached?.set(meet, observed);
  }
  if (cached?.size) {
    for (const { meet, endDate, endDateReconciled } of downloads) {
      const listed = cached.get(meet);
      if (listed === undefined || known.has(meet)) continue;
      if (endDateReconciled) {
        cached.set(meet, endDate ?? '');
        known.set(meet, endDate ?? '');
        continue;
      }
      const savedDay = toMeetCalendarDate(endDate);
      const listedDay = toMeetCalendarDate(listed);
      if (!endDate || !savedDay || !listedDay) {
        cached.set(meet, '');
        known.set(meet, '');
      } else {
        known.set(meet, listedDay < savedDay ? endDate : listed);
      }
    }
  }
  let previous = initial;
  const current = (requested?: string) => {
    const latest = live();
    const dates = latest ? known : cached;
    if (!dates) return null;
    if (latest && latest !== previous) {
      for (const [meet, end] of latest) known.set(meet, end);
      previous = latest;
    }
    const update = (meet: string) => {
      const end = latestListedEnd(meet, latest);
      if (end !== undefined) dates.set(meet, end);
    };
    if (requested !== undefined) update(requested);
    else for (const { meet } of downloads) update(meet);
    return dates;
  };
  const endOf = (meet: string, saved?: string) => current(meet)?.get(meet) ?? (cached ? saved : undefined);
  return { current, endOf, live };
});

export const meetsListSaved = (meets: Meet[]) => storeJson(MEETS_LIST_CACHE_KEY, meets);

export const cachedMeetNamed = (name: string) => cachedMeets.pipe(Effect.map((meets) => meets.find((meet) => meet.name === name) ?? null));
