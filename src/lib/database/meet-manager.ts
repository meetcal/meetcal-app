import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { MeetName } from '@/data/types/meet';
import { isSnapshotFresh, uniqueAthleteNames } from '@/lib/athletes';
import { implicitMeetDataCleared } from '@/lib/database/meet-data-clears';
import { isMeetExplicitlyDownloaded } from '@/lib/database/meet-downloads-registry';
import { getMeetAthletesSyncedAt, getMeetAthletesTag } from '@/lib/database/offline-store-index';
import { orphanedHistoryPruned } from '@/lib/database/athlete-history-clears';
import { markMeetAthletesCurrent, saveMeetAthletes } from '@/lib/database/meet-data-saves';
import { isNetworkAvailable } from '@/lib/networkUtils';
import { freshMeetPackage } from '@/lib/api/meet-package-api';
import { promised, thrownError } from '@/lib/effects';
import { fetchRosterTagged } from './queries';
import { requireStored, scheduleResource } from './schedule-resource';
import { ATTEMPT_HISTORY_YEARS, getHistoryCutoffDate } from '@/utils/dateTime';
import { devLog } from '@/lib/logger';
import { packageEtagSaved } from './package-etags';
import { captureClearEpoch, isClearRunning, waitForClears, wasClearedSince } from './offline-clears';
import { PrefetchCancelledError, criticalPrefetchRequests, fullPrefetchRequests, isMeetBeingOpened, isNotCancelled, unlessClearedSince, type FullPrefetchRequest, type StillWanted } from './prefetch-requests';
import { cleanupOldMeetData, meetAccessTouched, oldMeetDataCleanedUp, touchMeetAccess } from './meet-cache-eviction';
import { meetPackageIngested, packageAthletes, packageForPrefetch } from './meet-package-ingest';
import { athleteHistoryDownloaded, athleteHistoryPlanned } from './athlete-history-download';

const FULL_PREFETCH_DELAY_MS = 5000;

export const ROSTER_PREFETCH_AFTER_FIRST_SCREEN_MS = 300;

export const ROSTER_PREFETCH_MAX_DEFER_MS = 3000;

const rosterExpediters = new Map<MeetName, () => void>();

function rosterTurn(after: Promise<unknown>): { ready: Promise<void>; expedite: () => void } {
  let released = false;
  let afterTimer: ReturnType<typeof setTimeout> | null = null;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = () => {
      if (released) return;
      released = true;
      clearTimeout(capTimer);
      if (afterTimer !== null) clearTimeout(afterTimer);
      resolve();
    };
  });
  const capTimer = setTimeout(release, ROSTER_PREFETCH_MAX_DEFER_MS);
  const settle = () => {
    if (released) return;
    afterTimer = setTimeout(release, ROSTER_PREFETCH_AFTER_FIRST_SCREEN_MS);
  };
  after.then(settle, settle);
  return { ready, expedite: release };
}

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
};

const packageFailed = (meet: MeetName, message: string, etag?: null) => (failure: unknown) =>
  Effect.sync((): PackagePass => {
    console.error(message, { meet, error: thrownError(failure) });
    return { rosterNames: null, changedNames: null, packageChanged: false, etag };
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
  const { rosterNames, changedNames, packageChanged, etag }: PackagePass = yield* packageStored(meet, historyCutoffDate, stillWanted);
  yield* stillWanted;

  const force = options.forceHistoryRefresh === true;
  const history = rosterNames
    ? yield* athleteHistoryPlanned(meet, rosterNames, { packageChanged, changedNames, force }).pipe(Effect.catch(planFailed(meet)))
    : null;
  if (etag !== undefined) yield* packageEtagSaved(meet, history?.recorded ? etag : null);
  const historyComplete = history !== null && (yield* athleteHistoryDownloaded(meet, history, stillWanted));

  yield* meetAccessTouched(meet);
  yield* oldMeetDataCleanedUp;

  const missing = rosterNames ? 'athlete_history' : 'meet_package';
  if (!historyComplete) yield* Effect.fail(new PrefetchIncomplete({ message: `Offline prefetch incomplete (${meet}): ${missing}` }));
});

export async function prefetchCriticalMeetData(meet: MeetName, options: WarmMeetOptions = {}) {
  const inFlight = criticalPrefetchRequests.get(meet);
  if (inFlight) {
    if (!options.rosterAfter) rosterExpediters.get(meet)?.();
    return inFlight;
  }

  const turn = options.rosterAfter ? rosterTurn(options.rosterAfter) : null;
  if (turn) rosterExpediters.set(meet, turn.expedite);

  const request = (async () => {
    const hasNetwork = await isNetworkAvailable();
    if (!hasNetwork) return;

    const scheduleRequest = scheduleResource.revalidate(meet).then(requireStored);

    const startedAt = captureClearEpoch();
    const syncRosterUnlessCleared = async () => {
      const answer = await fetchRosterTagged(meet, await getMeetAthletesTag(meet));
      if (wasClearedSince(meet, startedAt)) return;
      if (answer.status === 'unchanged') await markMeetAthletesCurrent(meet);
      else await saveMeetAthletes(meet, answer.value, answer.tag);
    };
    const rosterStoredWhileDeferred = async () =>
      isSnapshotFresh(await getMeetAthletesSyncedAt(meet), Date.now()) || wasClearedSince(meet, startedAt);
    const athletesRequest = turn
      ? turn.ready.then(async () => {
          if (await rosterStoredWhileDeferred()) return;
          await syncRosterUnlessCleared();
        })
      : syncRosterUnlessCleared();

    const [scheduleResult, athletesResult] = await Promise.allSettled([
      scheduleRequest,
      athletesRequest,
    ]);

    if (scheduleResult.status === 'rejected' && athletesResult.status === 'rejected') {
      throw new Error(`Critical meet prefetch failed for ${meet}`);
    }

    await touchMeetAccess(meet);
    await cleanupOldMeetData();
  })().finally(() => {
    criticalPrefetchRequests.delete(meet);
    if (turn) {
      turn.expedite();
      if (rosterExpediters.get(meet) === turn.expedite) rosterExpediters.delete(meet);
    }
  });

  criticalPrefetchRequests.set(meet, request);
  return request;
}

export function warmMeetData(meet: MeetName, options: WarmMeetOptions = {}): Promise<void> {
  return prefetchCriticalMeetData(meet, options).then(async () => {
    const isDownloaded = await isMeetExplicitlyDownloaded(meet);
    if (!isDownloaded) return;

    const prefetchUnlessClearedMeanwhile = async () => {
      await waitForClears(meet);
      const epoch = captureClearEpoch();
      if (!(await isMeetExplicitlyDownloaded(meet).catch(() => false))) return;
      if (wasClearedSince(meet, epoch)) return;
      prefetchMeetData(meet).catch((error) => {
        if (error instanceof PrefetchCancelledError) {
          devLog('Deferred full meet prefetch stopped by a clear', { meet });
          return;
        }
        console.error('Deferred full meet prefetch failed:', { meet, error });
      });
    };
    setTimeout(() => void prefetchUnlessClearedMeanwhile(), FULL_PREFETCH_DELAY_MS);
  });
}
