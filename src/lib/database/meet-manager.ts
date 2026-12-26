import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Latch from 'effect/Latch';
import * as Result from 'effect/Result';

import { MeetName } from '@/data/types/meet';
import { isSnapshotFresh, uniqueAthleteNames } from '@/lib/athletes';
import { implicitMeetDataCleared } from '@/lib/database/meet-data-clears';
import { explicitlyDownloaded } from '@/lib/database/meet-downloads-registry';
import { meetAthletesSyncedAt, meetAthletesTag, meetEntryUpdated } from '@/lib/database/offline-store-index';
import { orphanedHistoryPruned } from '@/lib/database/athlete-history-clears';
import { meetAthletesSaved, storedRosterCurrent } from '@/lib/database/meet-data-saves';
import { isNetworkAvailable } from '@/lib/networkUtils';
import { freshMeetPackage } from '@/lib/api/meet-package-api';
import { isPassRefusal } from '@/lib/api/meetcal-api';
import { accessPassGeneration } from '@/lib/api/premium-queries';
import { attempting, bugsReported, promised, thrownError } from '@/lib/effects';
import { SubscriptionUnchecked } from '@/lib/subscription-unchecked';
import { latestRoster } from './queries';
import { requireStored, scheduleResource } from './schedule-resource';
import { ATTEMPT_HISTORY_YEARS, getHistoryCutoffDate } from '@/utils/dateTime';
import { devLog } from '@/lib/logger';
import { packageEtagSaved } from './package-etags';
import { captureClearEpoch, isClearRunning, waitForClears, wasClearedSince, type ClearEpoch } from './offline-clears';
import { PrefetchCancelledError, criticalPrefetchRequests, fullPrefetchRequests, isMeetBeingOpened, isNotCancelled, unlessClearedSince, type CriticalPrefetchRequest, type FullPrefetchRequest, type StillWanted } from './prefetch-requests';
import { meetAccessTouched, oldMeetDataCleanedUp } from './meet-cache-eviction';
import { packagePairRefreshed } from './meet-package-pair';
import { isOfflineCopy } from './meet-package-health';
import { isNotOutrun, OUTRUN_RETRIES, PackageOutrun, packageRevision, separateCopiesRemoved } from './meet-package-store';
import { meetPackageIngested, packageAthletes, packageForPrefetch } from './meet-package-ingest';
import { athleteHistoryDownloaded, athleteHistoryPlanned, failedOutcome, type DownloadOutcome } from './athlete-history-download';

const FULL_PREFETCH_DELAY_MS = 5000;

export const ROSTER_PREFETCH_AFTER_FIRST_SCREEN_MS = 300;

export const ROSTER_PREFETCH_MAX_DEFER_MS = 3000;

const rosterTurn = (firstScreen: Promise<unknown>, expedited: Latch.Latch) =>
  Effect.raceAllFirst([
    Effect.promise(() => firstScreen.catch(() => undefined)).pipe(Effect.andThen(Effect.sleep(ROSTER_PREFETCH_AFTER_FIRST_SCREEN_MS))),
    Effect.sleep(ROSTER_PREFETCH_MAX_DEFER_MS),
    expedited.await,
  ]);

export type WarmMeetOptions = {
  rosterAfter?: Promise<unknown>;
};

export type PrefetchMeetOptions = {
  forceHistoryRefresh?: boolean;
};

export async function prefetchMeetData(
  meet: MeetName,
  options: PrefetchMeetOptions = {},
): Promise<void> {
  const startedAt = captureClearEpoch();
  let waitedForOne = false;
  for (;;) {
    if (wasClearedSince(meet, startedAt)) throw new PrefetchCancelledError({ message: `Offline prefetch cancelled by a clear (${meet})` });
    if (isClearRunning(meet)) {
      await waitForClears(meet);
      continue;
    }
    const inFlight = fullPrefetchRequests.get(meet);
    if (!inFlight) break;
    const superseded = wasClearedSince(meet, inFlight.startedAt) || inFlight.account !== accessPassGeneration();
    if (!superseded && (!options.forceHistoryRefresh || waitedForOne)) return inFlight.promise;
    await inFlight.promise.catch(() => undefined);
    waitedForOne ||= !superseded;
  }

  const entry: FullPrefetchRequest = {
    startedAt,
    account: accessPassGeneration(),
    promise: promised(meetPrefetched(meet, options, unlessClearedSince(meet, startedAt))).finally(
      () => {
        if (fullPrefetchRequests.get(meet) === entry) fullPrefetchRequests.delete(meet);
      },
    ),
  };
  fullPrefetchRequests.set(meet, entry);
  return entry.promise;
}

export class PrefetchIncomplete extends Data.TaggedError('PrefetchIncomplete')<{ message: string; refused?: boolean }> {}

type PackagePass = {
  rosterNames: string[] | null;
  changedNames: string[] | null;
  packageChanged: boolean;
  etag?: string | null;
  refused?: boolean;
  outcome?: DownloadOutcome;
};

const packageFailed = (meet: MeetName, message: string, etag?: null) => (failure: unknown) =>
  Effect.sync((): PackagePass => {
    const error = thrownError(failure);
    console.error(message, { meet, error });
    return { rosterNames: null, changedNames: null, packageChanged: false, etag, refused: isPassRefusal(failure), outcome: failedOutcome(error) };
  });

const packageStoredAfterCleanup = Effect.fnUntraced(function* (meet: MeetName, historyCutoffDate: string, stillWanted: StillWanted) {
  yield* implicitMeetDataCleared(meet, { skip: isMeetBeingOpened });
  yield* stillWanted;
  const revision = packageRevision(meet);
  const fresh = yield* freshMeetPackage(meet, historyCutoffDate);
  yield* stillWanted;
  yield* orphanedHistoryPruned({ keepNames: uniqueAthleteNames(packageAthletes(fresh.package)) });
  yield* stillWanted;
  const { rosterNames } = yield* meetPackageIngested(meet, fresh, revision);
  return { rosterNames, changedNames: null, packageChanged: true, etag: fresh.etag };
});

const isStorageFull = (failure: { message: string }) => failure.message.includes('SQLITE_FULL');

const packageStoredOnce = Effect.fnUntraced(function* (meet: MeetName, historyCutoffDate: string, stillWanted: StillWanted) {
  const recovered = (etag?: null) => (failure: { message: string }) =>
    isStorageFull(failure)
      ? packageStoredAfterCleanup(meet, historyCutoffDate, stillWanted).pipe(
          Effect.catchIf((error) => isNotCancelled(error) && isNotOutrun(error), packageFailed(meet, 'Prefetch meet package failed after cleanup retry:', null)),
        )
      : packageFailed(meet, 'Prefetch meet package failed:', etag)(failure);

  const revision = packageRevision(meet);
  const answer = yield* Effect.result(packageForPrefetch(meet, historyCutoffDate));
  if (Result.isFailure(answer)) return yield* recovered()(answer.failure);
  yield* stillWanted;
  const fetched = answer.success;
  if (fetched.status === 'not_modified') {
    return { rosterNames: fetched.athleteNames, changedNames: null, packageChanged: false } satisfies PackagePass;
  }
  return yield* meetPackageIngested(meet, fetched, revision, fetched.replacesIngested).pipe(
    Effect.map((ingested): PackagePass => ({ ...ingested, packageChanged: true, etag: fetched.etag })),
    Effect.catchIf(isNotOutrun, recovered(null)),
  );
});

const packageStored = (meet: MeetName, historyCutoffDate: string, stillWanted: StillWanted) =>
  packageStoredOnce(meet, historyCutoffDate, stillWanted).pipe(
    Effect.retry({ times: OUTRUN_RETRIES, while: (failure) => failure instanceof PackageOutrun }),
    Effect.catchTag('PackageOutrun', packageFailed(meet, 'Prefetch meet package failed:', null)),
  );

const planFailed = (meet: MeetName) => (failure: unknown) =>
  Effect.sync(() => {
    console.error('Prefetch athlete history failed:', { meet, error: thrownError(failure) });
    return null;
  });

const meetPrefetched = Effect.fnUntraced(function* (meet: MeetName, options: PrefetchMeetOptions, stillWanted: StillWanted) {
  yield* meetAccessTouched(meet);
  const historyCutoffDate = getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS);
  const { rosterNames, changedNames, packageChanged, etag, refused, outcome: packageOutcome = 'failed' }: PackagePass = yield* packageStored(meet, historyCutoffDate, stillWanted);
  yield* stillWanted;

  if (rosterNames && !packageChanged) yield* separateCopiesRemoved(meet);
  const force = options.forceHistoryRefresh === true;
  const history = rosterNames
    ? yield* athleteHistoryPlanned(meet, rosterNames, { packageChanged, changedNames, force }).pipe(Effect.catch(planFailed(meet)))
    : null;
  if (etag !== undefined) yield* packageEtagSaved(meet, history?.recorded ? etag : null);
  const outcome = history === null ? packageOutcome : yield* athleteHistoryDownloaded(meet, history, stillWanted);
  yield* stillWanted;
  if (outcome === 'saved') yield* meetEntryUpdated(meet, () => ({ packageSyncedAt: Date.now(), athletesSyncedAt: Date.now() }));

  yield* meetAccessTouched(meet);
  yield* oldMeetDataCleanedUp;
  yield* stillWanted;

  if (outcome === 'unchecked') yield* Effect.fail(new SubscriptionUnchecked());
  const missing = rosterNames ? 'athlete_history' : 'meet_package';
  if (outcome === 'failed') yield* Effect.fail(new PrefetchIncomplete({ message: `Offline prefetch incomplete (${meet}): ${missing}`, refused }));
});

const rosterSynced = Effect.fnUntraced(function* (meet: MeetName, startedAt: ClearEpoch) {
  const answer = yield* latestRoster(meet, yield* meetAthletesTag(meet));
  if (wasClearedSince(meet, startedAt)) return;
  if (answer.status === 'unchanged') yield* storedRosterCurrent(meet);
  else yield* meetAthletesSaved(meet, answer.value, answer.tag);
});

const rosterDue = Effect.fnUntraced(function* (meet: MeetName, turn: Fiber.Fiber<void> | null) {
  if (!turn) return true;
  yield* Fiber.join(turn);
  return !isSnapshotFresh(yield* meetAthletesSyncedAt(meet), Date.now());
});

const rosterSyncedInTurn = Effect.fnUntraced(function* (meet: MeetName, startedAt: ClearEpoch, turn: Fiber.Fiber<void>) {
  if (!(yield* rosterDue(meet, turn))) return;
  if (wasClearedSince(meet, startedAt)) return;
  yield* rosterSynced(meet, startedAt);
});

const criticalMeetPrefetched = Effect.fnUntraced(function* (meet: MeetName, startedAt: ClearEpoch, rosterWait: Effect.Effect<void> | null) {
  const turn = rosterWait && (yield* Effect.forkChild(rosterWait, { startImmediately: true }));
  if (!(yield* Effect.promise(() => isNetworkAvailable()))) return false;

  if (isClearRunning(meet) || wasClearedSince(meet, startedAt)) return false;
  let isRefreshed = true;
  const incomplete = new PrefetchIncomplete({ message: `Critical meet prefetch failed for ${meet}` });
  if (yield* isOfflineCopy(meet).pipe(Effect.mapError(() => incomplete))) {
    const pair = yield* packagePairRefreshed(meet, startedAt, rosterDue(meet, turn)).pipe(
      bugsReported(`Saving the schedule and start list of ${meet} hit a bug`),
      Effect.mapError(() => incomplete),
    );
    isRefreshed = pair?.isSaved ?? false;
  } else {
    const [schedule, roster] = yield* Effect.all(
      [
        Effect.result(attempting(() => scheduleResource.revalidate(meet).then(requireStored))),
        Effect.result(
          (turn ? rosterSyncedInTurn(meet, startedAt, turn) : rosterSynced(meet, startedAt)).pipe(
            bugsReported(`Saving the start list of ${meet} hit a bug`),
          ),
        ),
      ],
      { concurrency: 'unbounded' },
    );
    if (Result.isFailure(schedule) && Result.isFailure(roster)) yield* Effect.fail(incomplete);
  }

  if (wasClearedSince(meet, startedAt)) return false;
  yield* meetAccessTouched(meet);
  yield* oldMeetDataCleanedUp;
  return isRefreshed;
});

export function prefetchCriticalMeetData(meet: MeetName, { rosterAfter }: WarmMeetOptions = {}): Promise<boolean> {
  const inFlight = criticalPrefetchRequests.get(meet);
  if (inFlight && !wasClearedSince(meet, inFlight.startedAt)) {
    if (!rosterAfter) inFlight.rosterExpedited.openUnsafe();
    return inFlight.promise;
  }

  const startedAt = captureClearEpoch();
  const rosterExpedited = Latch.makeUnsafe();
  const request: CriticalPrefetchRequest = {
    startedAt,
    rosterExpedited,
    promise: promised(criticalMeetPrefetched(meet, startedAt, rosterAfter ? rosterTurn(rosterAfter, rosterExpedited) : null)).finally(() => {
      if (criticalPrefetchRequests.get(meet) === request) criticalPrefetchRequests.delete(meet);
    }),
  };
  criticalPrefetchRequests.set(meet, request);
  return request.promise;
}

const downloadRefreshedLater = Effect.fnUntraced(function* (meet: MeetName) {
  yield* Effect.sleep(FULL_PREFETCH_DELAY_MS);
  yield* Effect.promise(() => waitForClears(meet));
  const epoch = captureClearEpoch();
  if (!(yield* explicitlyDownloaded(meet)) || wasClearedSince(meet, epoch)) return;
  yield* attempting(() => prefetchMeetData(meet)).pipe(
    Effect.catch(({ cause }) =>
      Effect.sync(() => {
        if (cause instanceof PrefetchCancelledError) devLog('Deferred full meet prefetch stopped by a clear', { meet });
        else console.error('Deferred full meet prefetch failed:', { meet, error: cause });
      }),
    ),
  );
});

export async function warmMeetData(meet: MeetName, options: WarmMeetOptions = {}): Promise<void> {
  await prefetchCriticalMeetData(meet, options);
  if (await promised(explicitlyDownloaded(meet))) void Effect.runPromise(downloadRefreshedLater(meet));
}
