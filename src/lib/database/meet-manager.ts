import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Latch from 'effect/Latch';
import * as Result from 'effect/Result';

import { MeetName } from '@/data/types/meet';
import { isSnapshotFresh, uniqueAthleteNames } from '@/lib/athletes';
import { implicitMeetDataCleared } from '@/lib/database/meet-data-clears';
import { explicitlyDownloaded } from '@/lib/database/meet-downloads-registry';
import { meetAthletesSyncedAt, meetAthletesTag } from '@/lib/database/offline-store-index';
import { orphanedHistoryPruned } from '@/lib/database/athlete-history-clears';
import { meetAthletesSaved, storedRosterCurrent } from '@/lib/database/meet-data-saves';
import { isNetworkAvailable } from '@/lib/networkUtils';
import { freshMeetPackage } from '@/lib/api/meet-package-api';
import { attempting, bugsReported, promised, thrownError } from '@/lib/effects';
import { SubscriptionUnchecked } from '@/lib/subscription-unchecked';
import { latestRoster } from './queries';
import { requireStored, scheduleResource } from './schedule-resource';
import { ATTEMPT_HISTORY_YEARS, getHistoryCutoffDate } from '@/utils/dateTime';
import { devLog } from '@/lib/logger';
import { packageEtagSaved } from './package-etags';
import { captureClearEpoch, isClearRunning, waitForClears, wasClearedSince, type ClearEpoch } from './offline-clears';
import { PrefetchCancelledError, criticalPrefetchRequests, fullPrefetchRequests, isMeetBeingOpened, isNotCancelled, unlessClearedSince, type FullPrefetchRequest, type StillWanted } from './prefetch-requests';
import { meetAccessTouched, oldMeetDataCleanedUp } from './meet-cache-eviction';
import { meetPackageIngested, packageAthletes, packageForPrefetch } from './meet-package-ingest';
import { athleteHistoryDownloaded, athleteHistoryPlanned, failedOutcome, type DownloadOutcome } from './athlete-history-download';

const FULL_PREFETCH_DELAY_MS = 5000;

export const ROSTER_PREFETCH_AFTER_FIRST_SCREEN_MS = 300;

export const ROSTER_PREFETCH_MAX_DEFER_MS = 3000;

const rosterExpediters = new Map<MeetName, Latch.Latch>();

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
  let waitedForOne = false;
  for (;;) {
    if (isClearRunning(meet)) {
      await waitForClears(meet);
      continue;
    }
    const inFlight = fullPrefetchRequests.get(meet);
    if (!inFlight) break;
    const superseded = wasClearedSince(meet, inFlight.startedAt);
    if (!superseded && (!options.forceHistoryRefresh || waitedForOne)) return inFlight.promise;
    await inFlight.promise.catch(() => undefined);
    waitedForOne = true;
  }

  const startedAt = captureClearEpoch();
  const entry: FullPrefetchRequest = {
    startedAt,
    promise: promised(meetPrefetched(meet, options, unlessClearedSince(meet, startedAt))).finally(
      () => {
        if (fullPrefetchRequests.get(meet) === entry) fullPrefetchRequests.delete(meet);
      },
    ),
  };
  fullPrefetchRequests.set(meet, entry);
  return entry.promise;
}

class PrefetchIncomplete extends Data.TaggedError('PrefetchIncomplete')<{ message: string }> {}

type PackagePass = {
  rosterNames: string[] | null;
  changedNames: string[] | null;
  packageChanged: boolean;
  etag?: string | null;
  outcome?: DownloadOutcome;
};

const packageFailed = (meet: MeetName, message: string, etag?: null) => (failure: unknown) =>
  Effect.sync((): PackagePass => {
    const error = thrownError(failure);
    console.error(message, { meet, error });
    return { rosterNames: null, changedNames: null, packageChanged: false, etag, outcome: failedOutcome(error) };
  });

const packageStoredAfterCleanup = Effect.fnUntraced(function* (meet: MeetName, historyCutoffDate: string, stillWanted: StillWanted) {
  yield* implicitMeetDataCleared(meet, { skip: isMeetBeingOpened });
  yield* stillWanted;
  const fresh = yield* freshMeetPackage(meet, historyCutoffDate);
  yield* orphanedHistoryPruned({ keepNames: uniqueAthleteNames(packageAthletes(fresh.package)) });
  const { rosterNames } = yield* meetPackageIngested(meet, fresh.package);
  return { rosterNames, changedNames: null, packageChanged: true, etag: fresh.etag };
});

const isStorageFull = (failure: { message: string }) => failure.message.includes('SQLITE_FULL');

const packageStored = Effect.fnUntraced(function* (meet: MeetName, historyCutoffDate: string, stillWanted: StillWanted) {
  const recovered = (etag?: null) => (failure: { message: string }) =>
    isStorageFull(failure)
      ? packageStoredAfterCleanup(meet, historyCutoffDate, stillWanted).pipe(
          Effect.catchIf(isNotCancelled, packageFailed(meet, 'Prefetch meet package failed after cleanup retry:', null)),
        )
      : packageFailed(meet, 'Prefetch meet package failed:', etag)(failure);

  const answer = yield* Effect.result(packageForPrefetch(meet, historyCutoffDate));
  if (Result.isFailure(answer)) return yield* recovered()(answer.failure);
  yield* stillWanted;
  const fetched = answer.success;
  if (fetched.status === 'not_modified') {
    return { rosterNames: fetched.athleteNames, changedNames: null, packageChanged: false } satisfies PackagePass;
  }
  return yield* meetPackageIngested(meet, fetched.package, { findChanges: fetched.replacesIngested }).pipe(
    Effect.map((ingested): PackagePass => ({ ...ingested, packageChanged: true, etag: fetched.etag })),
    Effect.catch(recovered(null)),
  );
});

const planFailed = (meet: MeetName) => (failure: unknown) =>
  Effect.sync(() => {
    console.error('Prefetch athlete history failed:', { meet, error: thrownError(failure) });
    return null;
  });

const meetPrefetched = Effect.fnUntraced(function* (meet: MeetName, options: PrefetchMeetOptions, stillWanted: StillWanted) {
  yield* meetAccessTouched(meet);
  const historyCutoffDate = getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS);
  const { rosterNames, changedNames, packageChanged, etag, outcome: packageOutcome = 'failed' }: PackagePass = yield* packageStored(meet, historyCutoffDate, stillWanted);
  yield* stillWanted;

  const force = options.forceHistoryRefresh === true;
  const history = rosterNames
    ? yield* athleteHistoryPlanned(meet, rosterNames, { packageChanged, changedNames, force }).pipe(Effect.catch(planFailed(meet)))
    : null;
  if (etag !== undefined) yield* packageEtagSaved(meet, history?.recorded ? etag : null);
  const outcome = history === null ? packageOutcome : yield* athleteHistoryDownloaded(meet, history, stillWanted);

  yield* meetAccessTouched(meet);
  yield* oldMeetDataCleanedUp;

  if (outcome === 'unchecked') yield* Effect.fail(new SubscriptionUnchecked());
  const missing = rosterNames ? 'athlete_history' : 'meet_package';
  if (outcome === 'failed') yield* Effect.fail(new PrefetchIncomplete({ message: `Offline prefetch incomplete (${meet}): ${missing}` }));
});

const rosterSynced = Effect.fnUntraced(function* (meet: MeetName, startedAt: ClearEpoch) {
  const answer = yield* latestRoster(meet, yield* meetAthletesTag(meet));
  if (wasClearedSince(meet, startedAt)) return;
  if (answer.status === 'unchanged') yield* storedRosterCurrent(meet);
  else yield* meetAthletesSaved(meet, answer.value, answer.tag);
});

const rosterSyncedInTurn = Effect.fnUntraced(function* (meet: MeetName, startedAt: ClearEpoch, turn: Fiber.Fiber<void>) {
  yield* Fiber.join(turn);
  if (isSnapshotFresh(yield* meetAthletesSyncedAt(meet), Date.now())) return;
  if (wasClearedSince(meet, startedAt)) return;
  yield* rosterSynced(meet, startedAt);
});

const criticalMeetPrefetched = Effect.fnUntraced(function* (meet: MeetName, rosterWait: Effect.Effect<void> | null) {
  const turn = rosterWait && (yield* Effect.forkChild(rosterWait, { startImmediately: true }));
  if (!(yield* Effect.promise(() => isNetworkAvailable()))) return;

  const startedAt = captureClearEpoch();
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
  if (Result.isFailure(schedule) && Result.isFailure(roster)) {
    yield* Effect.fail(new PrefetchIncomplete({ message: `Critical meet prefetch failed for ${meet}` }));
  }

  yield* meetAccessTouched(meet);
  yield* oldMeetDataCleanedUp;
});

export function prefetchCriticalMeetData(meet: MeetName, { rosterAfter }: WarmMeetOptions = {}): Promise<void> {
  const inFlight = criticalPrefetchRequests.get(meet);
  if (inFlight) {
    if (!rosterAfter) rosterExpediters.get(meet)?.openUnsafe();
    return inFlight;
  }

  const expedited = Latch.makeUnsafe();
  if (rosterAfter) rosterExpediters.set(meet, expedited);
  const request = promised(criticalMeetPrefetched(meet, rosterAfter ? rosterTurn(rosterAfter, expedited) : null)).finally(() => {
    criticalPrefetchRequests.delete(meet);
    rosterExpediters.delete(meet);
  });
  criticalPrefetchRequests.set(meet, request);
  return request;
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
