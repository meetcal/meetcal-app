import * as Effect from 'effect/Effect';
import * as Atom from 'effect/reactivity/Atom';
import type { AtomRegistry } from 'effect/reactivity/AtomRegistry';

import type { AthleteMeetResult, LiftResult } from '@/data/types/athletes';
import type { MeetName } from '@/data/types/meet';
import { recentResults } from '@/lib/api/results-api';
import { filterSessionAthletes, rosterMembers, uniqueAthleteNames, type RosterMembers } from '@/lib/athletes';
import { calculateEstimates, type AthleteAttemptEstimate } from '@/lib/attempt-estimator';
import type { EstimatesLoadIssue } from '@/lib/attempt-estimator-copy';
import { viewAtom } from '@/lib/data/view-atom';
import { cachedResults } from '@/lib/database/athlete-history-store';
import { captureClearEpoch } from '@/lib/database/offline-clears';
import { latestSessionRoster } from '@/lib/database/queries';
import { sessionRosterSaved, storedSessionRoster } from '@/lib/database/session-roster-cache';
import { logged } from '@/lib/device-storage';
import { bugsAsFailures, bugsReported, thrownError } from '@/lib/effects';
import { isNetworkAvailable } from '@/lib/networkUtils';
import { earlyHistoryStarted, historyForNames } from '@/lib/session-history';
import { SubscriptionUnchecked } from '@/lib/subscription-unchecked';
import { ATTEMPT_HISTORY_YEARS, getHistoryCutoffDate } from '@/utils/dateTime';

export type AttemptEstimatesView = {
  estimates: AthleteAttemptEstimate[];
  loading: boolean;
  refreshing: boolean;
  loadIssue: EstimatesLoadIssue;
};

export type EstimatedSession = { meet: string; sessionNumber: number; platform: string };

export type AttemptEstimates = {
  view: Atom.Writable<AttemptEstimatesView>;
  loaded: Effect.Effect<void, never, AtomRegistry>;
};

const LOAD_STARTED: AttemptEstimatesView = { estimates: [], loading: true, refreshing: false, loadIssue: null };

const storedHistory = (athletes: LiftResult[]) =>
  cachedResults(uniqueAthleteNames(athletes)).pipe(
    Effect.map((resultsByName) => Object.values(resultsByName).flat()),
    bugsReported('Reading the stored history for the estimates hit a bug'),
    Effect.catch(() => Effect.succeed<AthleteMeetResult[]>([])),
  );

export const noAttemptEstimates = (): AttemptEstimates => ({
  view: viewAtom<AttemptEstimatesView>({ ...LOAD_STARTED, loading: false }),
  loaded: Effect.void,
});

export function attemptEstimatesOf({ meet, sessionNumber, platform }: EstimatedSession): AttemptEstimates {
  const meetId = meet as MeetName;
  const view = viewAtom(LOAD_STARTED);
  const change = (next: Partial<AttemptEstimatesView>) => Atom.update(view, (current) => ({ ...current, ...next }));

  const storedThenAsked = Effect.gen(function* () {
    const requestedAt = captureClearEpoch();
    const hasNetwork = yield* Effect.promise(isNetworkAvailable);
    const stored = yield* storedSessionRoster(meetId, sessionNumber, platform).pipe(
      bugsReported('Reading the stored session athletes hit a bug'),
      Effect.catch(() => Effect.succeed<LiftResult[]>([])),
    );

    const cutoffDate = getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS);
    const recentHistory = (members: RosterMembers) => (names: string[]) => recentResults(names, cutoffDate, members);
    const storedMembers = rosterMembers(stored);
    const early = hasNetwork ? yield* earlyHistoryStarted(uniqueAthleteNames(stored), recentHistory(storedMembers), storedMembers) : null;
    if (stored.length > 0) {
      const history = yield* storedHistory(stored);
      yield* change({ estimates: calculateEstimates(stored, history), loading: false, refreshing: hasNetwork });
    }
    if (!hasNetwork) return yield* change({ loadIssue: 'offline' });

    const roster = yield* latestSessionRoster(meetId, sessionNumber, platform);
    const athletes = filterSessionAthletes(roster, sessionNumber, platform);
    if (athletes.length === 0) return;
    yield* sessionRosterSaved(meetId, sessionNumber, platform, athletes, requestedAt).pipe(
      bugsAsFailures,
      Effect.catch(logged('Failed to cache estimator session athletes:', 'warn')),
      Effect.forkDetach,
    );

    const members = rosterMembers(athletes);
    const history = yield* historyForNames(uniqueAthleteNames(athletes), early, recentHistory(members), members);
    yield* change({ estimates: calculateEstimates(athletes, history) });
  });

  const loadFailed = (failure: unknown) =>
    logged('Error loading data:')(failure).pipe(Effect.andThen(change({ loadIssue: thrownError(failure) instanceof SubscriptionUnchecked ? 'unchecked' : 'failed' })));

  return {
    view,
    loaded: change(LOAD_STARTED).pipe(
      Effect.andThen(storedThenAsked),
      bugsAsFailures,
      Effect.catch(loadFailed),
      Effect.andThen(change({ loading: false, refreshing: false })),
    ),
  };
}
