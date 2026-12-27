import * as Effect from 'effect/Effect';

import type { MeetName } from '@/data/types/meet';
import { meetCalendarDateAnchor, toMeetCalendarDate } from '@/utils/dateTime';
import { awaitServerClock, getTrustedNow } from '@/lib/api/server-clock';
import { devLog } from '@/lib/logger';
import { allStorageKeys, logged } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { type CurrentMeets, downloadDates } from './meets-list-cache';
import { downloadEndDatesUpdated, recordedDownloads, storedDownloads } from './meet-downloads-registry';
import { meetDataCleared } from './meet-data-clears';

const WESTERNMOST_MEET_OFFSET_MS = 12 * 60 * 60 * 1000;

const NOON_TO_NEXT_MIDNIGHT_MS = 12 * 60 * 60 * 1000;

export function hasMeetEnded(endDate: string, now: number): boolean {
  const anchor = meetCalendarDateAnchor(toMeetCalendarDate(endDate));
  if (!anchor) return false;
  const endOfMeetDay =
    anchor.getTime() + NOON_TO_NEXT_MIDNIGHT_MS + WESTERNMOST_MEET_OFFSET_MS;
  return endOfMeetDay < now;
}

export const savedMeetDownloads = Effect.fnUntraced(function* (currentMeets?: CurrentMeets) {
  const [downloads] = yield* Effect.all([recordedDownloads, awaitServerClock()], { concurrency: 'unbounded' });
  if (downloads.length === 0) return null;
  return { downloads, dates: yield* downloadDates(currentMeets) };
});

export function downloadsToRefresh(saved: Effect.Success<ReturnType<typeof savedMeetDownloads>>) {
  if (!saved) return [];
  const { downloads, dates } = saved;
  const listed = dates.current();
  const now = getTrustedNow()?.getTime();
  return downloads.flatMap(({ meet, endDate: original }) => {
    const endDate = dates.endOf(meet, original);
    if (listed && now !== undefined && endDate && hasMeetEnded(endDate, now)) return [];
    return [{ name: meet, endDate, currentDates: dates.current }];
  });
}

const clearExpired = Effect.fnUntraced(function* (currentMeets?: CurrentMeets) {
  yield* awaitServerClock();
  const trustedNow = getTrustedNow();
  if (!trustedNow) {
    devLog('Skipping downloaded meet expiry: no server clock sample yet');
    return;
  }
  const now = trustedNow.getTime();
  const downloads = yield* storedDownloads;
  const downloadedIds = Object.keys(downloads);
  if (downloadedIds.length === 0) return;
  const dates = yield* downloadDates(currentMeets);
  if (!dates.current()) return;
  yield* downloadEndDatesUpdated(dates.current).pipe(
    Effect.catch(logged("Could not save downloaded meets' current end dates:", 'warn')),
  );
  const expired = (meetId: string) => {
    const endDate = dates.endOf(meetId, downloads[meetId]?.endDate);
    return endDate ? hasMeetEnded(endDate, now) : false;
  };
  const expiredMeetIds = downloadedIds.filter(expired);
  if (expiredMeetIds.length === 0) return;
  const storageKeys = yield* allStorageKeys;
  for (const meetId of expiredMeetIds) {
    if (!expired(meetId)) continue;
    yield* meetDataCleared(meetId as MeetName, { storageKeys, stillExpired: () => expired(meetId) }).pipe(
      bugsAsFailures,
      Effect.catch(logged('Error clearing expired downloaded meet:')),
    );
  }
});

export const expiredDownloadsCleared = (currentMeets?: CurrentMeets) =>
  clearExpired(currentMeets).pipe(bugsAsFailures, Effect.catch(logged('Error clearing expired downloaded meets:')));
