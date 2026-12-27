import * as Effect from 'effect/Effect';

import { meetCalendarDateAnchor, toMeetCalendarDate } from '@/utils/dateTime';
import { awaitServerClock, getTrustedNow } from '@/lib/api/server-clock';
import { devLog } from '@/lib/logger';
import { allStorageKeys, logged, loggedAs } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { type CurrentMeets, downloadDates, liveEndDates } from './meets-list-cache';
import { downloadEndDatesUpdated, downloadEntries, recordedDownloads, sameDownload, storedDownloads, withDownloadSnapshot } from './meet-downloads-registry';
import { meetDataCleared } from './meet-data-clears';
import { latestListedEnd, trackingDownloadDates } from './pending-download-dates';

const WESTERNMOST_MEET_OFFSET_MS = 12 * 60 * 60 * 1000;

const NOON_TO_NEXT_MIDNIGHT_MS = 12 * 60 * 60 * 1000;

export function hasMeetEnded(endDate: string, now: number): boolean {
  const anchor = meetCalendarDateAnchor(toMeetCalendarDate(endDate));
  if (!anchor) return false;
  const endOfMeetDay =
    anchor.getTime() + NOON_TO_NEXT_MIDNIGHT_MS + WESTERNMOST_MEET_OFFSET_MS;
  return endOfMeetDay < now;
}

const downloadSnapshot = Effect.fnUntraced(function* (currentMeets?: CurrentMeets) {
  const initial = liveEndDates(currentMeets)();
  const downloads = yield* recordedDownloads;
  if (downloads.length === 0) return null;
  yield* trackingDownloadDates(downloads.map(({ meet }) => meet), initial);
  return { downloads, dates: yield* downloadDates(downloads, currentMeets) };
});

export const savedMeetDownloads = Effect.fnUntraced(function* (currentMeets?: CurrentMeets) {
  const [snapshot] = yield* Effect.all([withDownloadSnapshot(downloadSnapshot(currentMeets)), awaitServerClock()], { concurrency: 'unbounded' });
  return snapshot;
});

export function downloadsToRefresh(saved: Effect.Success<ReturnType<typeof savedMeetDownloads>>) {
  if (!saved) return [];
  const { downloads, dates } = saved;
  const now = getTrustedNow()?.getTime();
  return downloads.flatMap((previous) => {
    const { meet, endDate: original, fromSchedule } = previous;
    const listed = latestListedEnd(meet, dates.live());
    const endDate = listed ?? dates.endOf(meet, original);
    if (now !== undefined && endDate && hasMeetEnded(endDate, now)) return [];
    const savedEndDate = fromSchedule ? listed ?? dates.current(meet)?.get(meet) : endDate ?? original;
    const uncertain = !fromSchedule && !previous.endDateReconciled && endDate === undefined && original !== undefined;
    return [{ name: meet, endDate: savedEndDate, currentDates: dates.live, previous, uncertain }];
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
  const dates = yield* downloadDates(entries, currentMeets);
  if (!dates.current()) return;
  const rememberDates = (snapshot: typeof downloads) =>
    downloadEndDatesUpdated(dates.current, snapshot).pipe(
      Effect.catch(loggedAs(snapshot, "Could not save downloaded meets' current end dates:", 'warn')),
    );
  const expected = yield* rememberDates(downloads);
  const expired = (meetId: string, saved?: string) => {
    const endDate = dates.endOf(meetId, saved);
    return endDate ? hasMeetEnded(endDate, now) : false;
  };
  const ended = entries.filter(({ meet, endDate }) => expired(meet, endDate));
  const storageKeys = ended.length ? yield* allStorageKeys : [];
  for (const { meet: meetId } of ended) {
    const snapshot = expected[meetId];
    if (!snapshot || !expired(meetId, snapshot.endDate)) continue;
    yield* meetDataCleared(meetId, {
      storageKeys,
      canRemove: (entry) => entry !== undefined && sameDownload(entry, snapshot) && expired(meetId, entry.endDate),
    }).pipe(
      bugsAsFailures,
      Effect.catch(logged('Error clearing expired downloaded meet:')),
    );
  }
  const latest = dates.current();
  if (latest && entries.some(({ meet }) => latest.has(meet) && latest.get(meet) !== expected[meet]?.endDate)) {
    yield* rememberDates(expected);
  }
});

export const expiredDownloadsCleared = (currentMeets?: CurrentMeets) =>
  clearExpired(currentMeets).pipe(bugsAsFailures, Effect.catch(logged('Error clearing expired downloaded meets:')));
