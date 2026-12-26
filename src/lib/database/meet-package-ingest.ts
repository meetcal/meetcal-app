import * as Effect from 'effect/Effect';

import { MeetName } from '@/data/types/meet';
import { normalizeAthleteName, uniqueAthleteNames } from '@/lib/athletes';
import { storedMeetData, storedMeetResults } from '@/lib/database/meet-data-reads';
import { athleteBestsSaved } from '@/lib/database/athlete-bests-store';
import { meetAthletesSaved, meetLiftingResultsSaved } from '@/lib/database/meet-data-saves';
import { type ApiMeetPackage, freshMeetPackage, type FreshMeetPackage, meetPackageUnlessUnchanged } from '@/lib/api/meet-package-api';
import { reading } from '@/lib/api/meetcal-api';
import { readApiAthletes, readApiLiftingResult } from '@/lib/api/api-athlete-mappers';
import { mapApiSchedule } from '@/lib/api/api-meet-mappers';
import { decoding } from '@/lib/device-storage';
import { packageEtagCleared, storedPackageEtag } from './package-etags';
import { namesWithChangedPackageData, packageYearBests, storedYearBests, yearBestsSaved } from './package-bests-snapshot';
import { pendingNamesSaved } from './history-download-state';
import { scheduleResource, storeRequired } from './schedule-resource';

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

const localRosterNames = (meet: MeetName) =>
  storedMeetData(meet).pipe(
    Effect.map(({ athletes }) => uniqueAthleteNames(athletes)),
    Effect.map((names) => (names.length > 0 ? names : null)),
    Effect.catch(() => Effect.succeed(null)),
  );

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
  const athleteNames = yield* localRosterNames(meet);
  if (athleteNames) return { status: 'not_modified' as const, athleteNames };
  yield* packageEtagCleared(meet);
  return yield* newHere;
});

export const packageAthletes = (pkg: ApiMeetPackage) => readApiAthletes(pkg.athletes, '/meets/package');

function packageRows(pkg: ApiMeetPackage) {
  const schedule = mapApiSchedule(pkg.schedule);
  const athletes = packageAthletes(pkg);
  return {
    schedule,
    athletes,
    athleteNames: uniqueAthleteNames(athletes),
    results: pkg.meet_results.map(readApiLiftingResult),
    yearBests: packageYearBests(pkg),
  };
}

type PackageRows = ReturnType<typeof packageRows>;

const changedNamesRecorded = Effect.fnUntraced(function* (meet: MeetName, { results, yearBests }: PackageRows) {
  const [storedResults, storedBests] = yield* Effect.all([storedMeetResults(meet), storedYearBests(meet)], {
    concurrency: 'unbounded',
  });
  if (!storedBests) return null;
  const changed = yield* decoding(() =>
    Array.from(namesWithChangedPackageData({ results, storedResults, yearBests, storedBests })),
  );
  return (yield* pendingNamesSaved(meet, changed)) ? changed : null;
});

export const meetPackageIngested = Effect.fnUntraced(function* (
  meet: MeetName,
  pkg: ApiMeetPackage,
  options: { findChanges: boolean } = { findChanges: false },
) {
  const rows = yield* reading(() => packageRows(pkg));
  const { schedule, athletes, athleteNames, results, yearBests } = rows;
  const changedNames = options.findChanges ? yield* changedNamesRecorded(meet, rows) : null;

  yield* storeRequired(yield* scheduleResource.publishFresh(schedule, meet));
  const rosterSaved = yield* meetAthletesSaved(meet, athletes);

  if (results.length > 0) {
    yield* reading(() => validatePrefetchedLiftingResults(meet, athleteNames, results));
    yield* meetLiftingResultsSaved(meet, results);
  }

  yield* athleteBestsSaved(Object.entries(yearBests).map(([name, bests]) => ({ owner: { name }, bests })), 'package');
  yield* yearBestsSaved(meet, yearBests);

  return { rosterNames: rosterSaved ? athleteNames : ((yield* localRosterNames(meet)) ?? []), changedNames };
});
