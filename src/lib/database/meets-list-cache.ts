import * as Effect from 'effect/Effect';

import type { Meet } from '@/data/types/meet';
import { decoding, loggedAs, storedText, storeJson } from '@/lib/device-storage';
import { isValidTimeZone } from '@/utils/timezone';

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

export const downloadDates = Effect.fnUntraced(function* (currentMeets?: CurrentMeets) {
  const live = liveEndDates(currentMeets);
  const initial = live() ?? (yield* listedEndDates);
  const current = () => live() ?? initial;
  const endOf = (meet: string, saved?: string) => current()?.get(meet) ?? initial?.get(meet) ?? saved;
  return { current, endOf };
});

export const meetsListSaved = (meets: Meet[]) => storeJson(MEETS_LIST_CACHE_KEY, meets);

export const cachedMeetNamed = (name: string) => cachedMeets.pipe(Effect.map((meets) => meets.find((meet) => meet.name === name) ?? null));
