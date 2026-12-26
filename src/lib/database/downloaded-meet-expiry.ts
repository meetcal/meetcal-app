import * as Effect from 'effect/Effect';

import { MeetName } from '@/data/types/meet';
import { meetCalendarDateAnchor, toMeetCalendarDate } from '@/utils/dateTime';
import { awaitServerClock, getTrustedNow } from '@/lib/api/server-clock';
import { devLog } from '@/lib/logger';
import { allStorageKeys, logged } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { cachedMeets } from './meets-list-cache';
import { downloadEndDatesUpdated, storedDownloads } from './meet-downloads-registry';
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

const expiredDownloadsCleared = Effect.gen(function* () {
  yield* Effect.promise(() => awaitServerClock());
  const trustedNow = getTrustedNow();
  if (!trustedNow) {
    devLog('Skipping downloaded meet expiry: no server clock sample yet');
    return;
  }
  const now = trustedNow.getTime();
  const downloads = yield* storedDownloads;
  const downloadedIds = Object.keys(downloads);
  if (downloadedIds.length === 0) return;
  const listedEndDates = new Map<string, string>();
  for (const meet of yield* cachedMeets) {
    if (downloads[meet.name] && meet.dates.end) listedEndDates.set(meet.name, meet.dates.end);
  }
  yield* downloadEndDatesUpdated(listedEndDates).pipe(
    Effect.catch(logged("Could not save downloaded meets' current end dates:", 'warn')),
  );
  const expiredMeetIds = downloadedIds.filter((meetId) => {
    const endDate = listedEndDates.get(meetId) ?? downloads[meetId]?.endDate;
    return endDate ? hasMeetEnded(endDate, now) : false;
  });
  if (expiredMeetIds.length === 0) return;
  const storageKeys = yield* allStorageKeys;
  for (const meetId of expiredMeetIds) {
    yield* meetDataCleared(meetId as MeetName, { storageKeys }).pipe(
      Effect.catch(logged('Error clearing expired downloaded meet:')),
    );
  }
});

export function clearExpiredDownloadedMeets(): Promise<void> {
  return promised(expiredDownloadsCleared.pipe(Effect.catch(logged('Error clearing expired downloaded meets:'))));
}
