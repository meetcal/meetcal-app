import * as Effect from 'effect/Effect';

import { MeetName } from '@/data/types/meet';
import { normalizeAthleteName, uniqueAthleteNames } from '@/lib/athletes';
import { storedMeetData, storedMeetResults } from '@/lib/database/meet-data-reads';
import { athleteBestsSaved } from '@/lib/database/athlete-bests-store';
import { meetLiftingResultsSaved } from '@/lib/database/meet-data-saves';
import { liftingResultsCleared, readableLiftingResults } from './lifting-results-blob';
import { liftingResultsStorageKey } from './offline-storage-keys';
import { isSchedule } from '@/lib/schedule-shape';
import { losesRows, packageSnapshotSaved } from './meet-package-store';
import { isOfflineCopy, localRosterNames } from './meet-package-health';
import { type ApiMeetPackage, freshMeetPackage, type FreshMeetPackage, meetPackageUnlessUnchanged } from '@/lib/api/meet-package-api';
import { reading } from '@/lib/api/meetcal-api';
import { readApiAthletes, readApiLiftingResult } from '@/lib/api/api-athlete-mappers';
import { mapApiSchedule } from '@/lib/api/api-meet-mappers';
import { decoding, loggedAs, StorageFailed } from '@/lib/device-storage';
import { caught, thrownError } from '@/lib/effects';
import { packageEtagCleared, storedPackageEtag } from './package-etags';
import { namesWithChangedPackageData, packageYearBests, storedYearBests, yearBestsSaved } from './package-bests-snapshot';
import { pendingNamesSaved } from './history-download-state';
import { calendarEventsFollow, scheduleResource, storeRequired } from './schedule-resource';

export function validatePrefetchedLiftingResults(
  meet: MeetName,
  athleteNames: string[],
  liftingResults: { name?: string | null }[],
): void {
  if (athleteNames.length > 0 && liftingResults.length > 0) {
    const athleteSet = new Set(athleteNames.map(normalizeAthleteName));
    const matchedCount = liftingResults.reduce((count, result) => {
      return athleteSet.has(normalizeAthleteName(result.name)) ? count + 1 : count;
    }, 0);

    if (matchedCount === 0) {
      throw new Error(`No matched lifting results fetched for meet athletes: ${meet}`);
    }
  }
}

type PackageForPrefetch =
  | ({ status: 'fresh'; replacesIngested: boolean } & FreshMeetPackage)
  | { status: 'not_modified'; athleteNames: string[] };

export const packageForPrefetch = Effect.fnUntraced(function* (meet: MeetName, historyCutoffDate: string) {
  const newHere = freshMeetPackage(meet, historyCutoffDate).pipe(
    Effect.map((fresh): PackageForPrefetch => ({ ...fresh, status: 'fresh', replacesIngested: false })),
  );
  const storedEtag = yield* storedPackageEtag(meet);
  if (storedEtag === null) return yield* newHere;

  const fetched = yield* meetPackageUnlessUnchanged(meet, historyCutoffDate, storedEtag);
  if (fetched.status === 'fresh') return { ...fetched, replacesIngested: true };
  const athleteNames = yield* localRosterNames(meet, storedEtag);
  if (athleteNames) return { status: 'not_modified' as const, athleteNames };
  yield* packageEtagCleared(meet);
  return yield* newHere;
});

export const packageAthletes = (pkg: ApiMeetPackage) => readApiAthletes(pkg.athletes, '/meets/package');

function packageRows(pkg: ApiMeetPackage) {
  const schedule = mapApiSchedule(pkg.schedule);
  const athletes = packageAthletes(pkg);
  if (!isSchedule(schedule) || (pkg.athletes.length > 0 && !athletes.length)) {
    throw new Error('Unreadable meet schedule or roster');
  }
  return {
    schedule,
    athletes,
    results: pkg.meet_results.map(readApiLiftingResult),
    yearBests: packageYearBests(pkg),
  };
}

type PackageRows = ReturnType<typeof packageRows>;

const changedNamesRecorded = Effect.fnUntraced(function* (meet: MeetName, { results, yearBests }: PackageRows) {
  const [storedResults, storedBests] = yield* Effect.all([storedMeetResults(meet), storedYearBests(meet)], {
    concurrency: 'unbounded',
  });
  if (!storedBests) {
    yield* packageEtagCleared(meet);
    return null;
  }
  const changed = yield* decoding(() =>
    Array.from(namesWithChangedPackageData({ results, storedResults, yearBests, storedBests })),
  );
  if (yield* pendingNamesSaved(meet, changed)) return changed;
  yield* packageEtagCleared(meet);
  return null;
});

const resultsToKeep = (meet: MeetName) =>
  readableLiftingResults(liftingResultsStorageKey(meet)).pipe(
    Effect.map((stored) => stored.length),
    Effect.catchTag('StoredUnreadable', loggedAs(0, 'Dropping meet results that cannot be read:', 'warn')),
  );

export const meetPackageIngested = Effect.fnUntraced(function* (
  meet: MeetName,
  fresh: FreshMeetPackage,
  revision: number,
  findChanges = false,
) {
  const rows = yield* reading(() => packageRows(fresh.package));
  const { results, yearBests } = rows;
  yield* reading(() => validatePrefetchedLiftingResults(meet, uniqueAthleteNames(rows.athletes), results));
  const stored = yield* storedMeetData(meet);
  const previous = stored.schedule;
  const isDownloaded = yield* isOfflineCopy(meet);
  const keepsStored = isDownloaded && losesRows(stored, rows);
  if (!isDownloaded && losesRows(stored, rows) && !rows.athletes.length) {
    yield* reading(() => {
      throw new Error(`The server has no schedule or roster for ${meet}, which was opened with one`);
    });
  }
  const { schedule, athletes } = keepsStored ? { schedule: stored.schedule ?? [], athletes: stored.athletes } : rows;
  const keptResults = keepsStored && results.length === 0 ? yield* resultsToKeep(meet) : 0;
  const changedNames = findChanges ? yield* changedNamesRecorded(meet, rows) : null;

  yield* packageSnapshotSaved(meet, { schedule, athletes, etag: fresh.etag, resultCount: keptResults || results.length, bestNames: Object.keys(yearBests).filter(normalizeAthleteName) }, revision);
  if (previous && !scheduleResource.isEqual(previous, schedule)) yield* calendarEventsFollow(meet, previous, schedule);
  yield* scheduleResource.publishFresh(schedule, meet).pipe(
    Effect.mapError((failure) => new StorageFailed(caught(thrownError(failure)))),
    Effect.flatMap(storeRequired),
  );

  if (results.length > 0) yield* meetLiftingResultsSaved(meet, results);
  else if (!keptResults) yield* liftingResultsCleared(liftingResultsStorageKey(meet));

  yield* athleteBestsSaved(Object.entries(yearBests).map(([name, bests]) => ({ owner: { name }, bests })), 'package');
  yield* yearBestsSaved(meet, yearBests);

  return { rosterNames: uniqueAthleteNames(athletes), changedNames };
});
