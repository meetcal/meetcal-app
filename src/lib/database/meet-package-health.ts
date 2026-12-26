import * as Effect from 'effect/Effect';
import type { MeetName } from '@/data/types/meet';
import { uniqueAthleteNames } from '@/lib/athletes';
import { storedText } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { readOldFormat } from '@/lib/old-formats';
import { storedBests } from './athlete-bests-store';
import { namesWithoutHistory } from './athlete-history-store';
import { storedPendingHistory } from './history-download-state';
import { readableLiftingResults, storedResultKeys } from './lifting-results-blob';
import { readableAthletes, storedSchedule } from './meet-data-reads';
import { recordedDownloads } from './meet-downloads-registry';
import { isMeetPackaged, usablePackage } from './meet-package-store';
import { athletesStorageKey, liftingResultsStorageKey, scheduleStorageKey } from './offline-storage-keys';
import { offlineStore } from './offline-store-index';

export const isOfflineCopy = (meet: MeetName) =>
  recordedDownloads.pipe(
    Effect.flatMap((downloads) => (downloads.some((download) => download.meet === meet) ? Effect.succeed(true) : isMeetPackaged(meet))),
  );

const countOfResults = (meet: MeetName) =>
  readableLiftingResults(liftingResultsStorageKey(meet)).pipe(
    Effect.map((results) => results.length),
    Effect.catchTag('StoredUnreadable', () => Effect.succeed(null)),
  );

const pendingNameCount = (meet: MeetName) =>
  storedPendingHistory.pipe(
    Effect.map((pending) => pending[meet]?.names.length ?? 0),
    Effect.catchTag('StoredUnreadable', () => Effect.succeed(null)),
  );

const isStored = (key: string) => storedText(key).pipe(Effect.map((raw) => raw !== null));

export const localRosterNames = Effect.fnUntraced(function* (meet: MeetName, etag?: string) {
  const pkg = yield* usablePackage(meet);
  if (!pkg || (etag !== undefined && pkg.etag !== etag)) return null;
  const entry = (yield* offlineStore).meets[meet];
  if (!entry?.packageSyncedAt && !(yield* pendingNameCount(meet))) return null;
  if ((yield* countOfResults(meet)) !== pkg.resultCount) return null;
  const names = pkg.bestNames;
  const saved = yield* storedBests(names.map((name) => ({ name })), Date.now());
  if (names.some((name) => !saved[name])) return null;
  return uniqueAthleteNames(pkg.athletes);
});

const isWholeWithoutPackage = Effect.fnUntraced(function* (meet: MeetName) {
  const pkg = yield* usablePackage(meet);
  if (pkg ? (yield* countOfResults(meet)) !== pkg.resultCount : !(yield* isStored(athletesStorageKey(meet)))) return false;
  const names = uniqueAthleteNames(yield* readableAthletes(meet));
  const hasUnpublishedSchedule = names.length === 0 && !(yield* isStored(scheduleStorageKey(meet)));
  if (!hasUnpublishedSchedule && !(yield* storedSchedule(meet))) return false;
  const resultsKey = liftingResultsStorageKey(meet);
  if ((yield* isStored(resultsKey)) && !(yield* storedResultKeys([resultsKey])).has(resultsKey)) return false;
  if ((yield* pendingNameCount(meet)) !== 0) return false;
  return (yield* namesWithoutHistory(names)).length === 0;
});

const downloadSyncTime = Effect.fnUntraced(function* (meet: MeetName) {
  const entry = (yield* offlineStore).meets[meet];
  const time = entry?.packageSyncedAt;
  if (time === undefined) {
    const isWhole = Boolean(entry?.lastSyncTime) && (yield* readOldFormat('downloadsInSeparateCopies', () => isWholeWithoutPackage(meet)));
    return isWhole ? (entry?.lastSyncTime ?? null) : null;
  }
  if (time === 0) return null;
  const names = yield* localRosterNames(meet);
  if (!names || (yield* namesWithoutHistory(names)).length) return null;
  return time;
});

export function getDownloadSyncTime(meet: MeetName): Promise<number | null> {
  return promised(downloadSyncTime(meet));
}
