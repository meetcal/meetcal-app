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

function parseCachedMeets(cached: string): Meet[] {
  const parsed: unknown = JSON.parse(cached);
  return Array.isArray(parsed) ? parsed.filter(isCachedMeet) : [];
}

export const cachedMeets = storedText(MEETS_LIST_CACHE_KEY).pipe(
  Effect.flatMap((cached) => decoding(() => (cached ? parseCachedMeets(cached) : []))),
  Effect.catch((failure) => loggedAs<Meet[]>([], 'Error reading cached meets list:')(failure)),
);

export const endDatesOf = (meets: readonly Meet[]) =>
  new Map(meets.flatMap(({ name, dates }): [string, string][] => (dates?.end ? [[name, dates.end]] : [])));

export const listedEndDates = cachedMeets.pipe(Effect.map(endDatesOf));

export const meetsListSaved = (meets: Meet[]) => storeJson(MEETS_LIST_CACHE_KEY, meets);

export const cachedMeetNamed = (name: string) => cachedMeets.pipe(Effect.map((meets) => meets.find((meet) => meet.name === name) ?? null));
