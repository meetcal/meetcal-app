import * as Effect from 'effect/Effect';

import { meetCalendarDateAnchor, toMeetCalendarDate } from '@/utils/dateTime';
import { awaitServerClock, getTrustedNow } from '@/lib/api/server-clock';
import { devLog } from '@/lib/logger';
import { allStorageKeys, logged } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { type CurrentMeets, downloadDates } from './meets-list-cache';
import { downloadEndDatesUpdated, downloadEntries, recordedDownloads, storedDownloads } from './meet-downloads-registry';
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
  return { downloads, currentDates: yield* downloadDates(downloads, currentMeets) };
});

export function downloadsToRefresh(saved: Effect.Success<ReturnType<typeof savedMeetDownloads>>) {
  if (!saved) return [];
  const { downloads, currentDates } = saved;
  const listed = currentDates();
  const now = getTrustedNow()?.getTime();
  return downloads.flatMap(({ meet, endDate: original }) => {
    const endDate = listed?.get(meet) ?? original;
    if (listed && now !== undefined && endDate && hasMeetEnded(endDate, now)) return [];
    return [{ name: meet, endDate, currentDates }];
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
  const entries = downloadEntries(downloads);
  if (entries.length === 0) return;
  const currentDates = yield* downloadDates(entries, currentMeets);
  if (!currentDates()) return;
  yield* downloadEndDatesUpdated(currentDates, downloads).pipe(
    Effect.catch(logged("Could not save downloaded meets' current end dates:", 'warn')),
  );
  const expired = (meetId: string, saved?: string) => {
    const endDate = currentDates()?.get(meetId) ?? saved;
    return endDate ? hasMeetEnded(endDate, now) : false;
  };
  const ended = entries.filter(({ meet, endDate }) => expired(meet, endDate));
  if (ended.length === 0) return;
  const storageKeys = yield* allStorageKeys;
  for (const { meet: meetId } of ended) {
    const snapshot = downloads[meetId];
    if (!snapshot || !expired(meetId, snapshot.endDate)) continue;
    yield* meetDataCleared(meetId, {
      storageKeys,
      canRemove: (entry) => entry?.markedAt === snapshot.markedAt && expired(meetId, entry.endDate),
    }).pipe(
      bugsAsFailures,
      Effect.catch(logged('Error clearing expired downloaded meet:')),
    );
  }
});

export const expiredDownloadsCleared = (currentMeets?: CurrentMeets) =>
  clearExpired(currentMeets).pipe(bugsAsFailures, Effect.catch(logged('Error clearing expired downloaded meets:')));
