import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Atom from 'effect/reactivity/Atom';
import type { AtomRegistry } from 'effect/reactivity/AtomRegistry';
import * as Result from 'effect/Result';

import type { AthleteLookup } from '@/data/types/athletes';
import { athleteLookup, type AthleteRequest } from '@/lib/api/results-api';
import { athleteRequestKey, rowsForRequest } from '@/lib/athlete-results-route';
import { setWithinLimit } from '@/lib/bounded-map';
import { viewAtom } from '@/lib/data/view-atom';
import { cachedAthleteResults } from '@/lib/database/athlete-history-store';
import { browsedResults, browsedResultsSaved } from '@/lib/database/browsed-athlete-results';
import { logged } from '@/lib/device-storage';
import { bugsAsFailures, bugsReported, caught, thrownError } from '@/lib/effects';
import type { AthleteMeetResult } from '@/types/athlete-results';
import { getHistoryCutoffDate, YEAR_BESTS_YEARS } from '@/utils/dateTime';

export type AthleteChoice = Extract<AthleteLookup, { kind: 'choose' }>;

export type ApiDetails = Pick<Extract<AthleteLookup, { kind: 'results' }>, 'lifter' | 'prs' | 'yearBests'>;

export type SavedResults = { rows: AthleteMeetResult[]; details: ApiDetails | null };

export type AthleteResultsOutcome = 'shown' | 'offline-partial' | 'kept-stale' | 'failed';

export type ShownResultsSource = 'offline' | 'saved' | 'api';

export function showsCareerStats(source: ShownResultsSource | null): boolean {
  return source === 'api' || source === 'saved';
}

export function canRetryFullHistory(outcome: AthleteResultsOutcome | null): boolean {
  return outcome === 'offline-partial' || outcome === 'kept-stale' || outcome === 'failed';
}

export function partialResultsStatus(input: {
  source: ShownResultsSource | null;
  outcome: AthleteResultsOutcome | null;
  isOffline: boolean;
}): string | null {
  const reason = input.isOffline ? 'Offline.' : 'Full history unavailable.';
  if (input.source === 'saved') {
    return input.outcome === 'kept-stale' ? `${reason} Showing the history saved on this device, which may be out of date.` : null;
  }
  if (input.source !== 'offline') return null;
  if (input.outcome === null) return 'Loading full history…';
  return `${reason} Showing downloaded data. PRs and success rates appear once the full history loads.`;
}

function keptOutcome(source: ShownResultsSource): AthleteResultsOutcome {
  if (source === 'offline') return 'offline-partial';
  if (source === 'saved') return 'kept-stale';
  return 'shown';
}

export type AthleteResultsView = {
  loading: boolean;
  athleteResults: AthleteMeetResult[];
  details: ApiDetails | null;
  choice: AthleteChoice | null;
  loadError: string | null;
  rowsSource: ShownResultsSource | null;
  loadOutcome: AthleteResultsOutcome | null;
};

type ShownResults = Omit<AthleteResultsView, 'loadError' | 'loadOutcome'>;

export type AnsweredPages = Map<string, ShownResults>;

export type AthleteResults = {
  view: Atom.Writable<AthleteResultsView>;
  loaded: (options: { keepsForOffline: boolean }) => Effect.Effect<void, never, AtomRegistry>;
};

export const ANSWERED_PAGES_LIMIT = 50;

const NOTHING_SHOWN: ShownResults = { loading: true, athleteResults: [], details: null, choice: null, rowsSource: null };

const rowsShown = (athleteResults: AthleteMeetResult[], rowsSource: ShownResultsSource, details: ApiDetails | null): ShownResults => ({
  loading: false,
  athleteResults,
  details,
  choice: null,
  rowsSource,
});

const choiceShown = (choice: AthleteChoice): ShownResults => ({ ...NOTHING_SHOWN, loading: false, choice });

const loadStarted = (shown: ShownResults): AthleteResultsView => ({ ...shown, loadError: null, loadOutcome: null });

export const noAthleteResults = (): AthleteResults => ({ view: viewAtom(loadStarted(NOTHING_SHOWN)), loaded: () => Effect.void });

export function athleteResultsOf(request: AthleteRequest, answered: AnsweredPages): AthleteResults {
  const key = athleteRequestKey(request);
  const view = viewAtom(loadStarted(answered.get(key) ?? NOTHING_SHOWN));
  const change = (next: Partial<AthleteResultsView>) => Atom.update(view, (current) => ({ ...current, ...next }));
  const sourceOnScreen = Atom.get(view).pipe(
    Effect.map(({ athleteResults, rowsSource }) => (athleteResults.length > 0 ? rowsSource : null)),
  );

  const savedCopyShown = Effect.gen(function* () {
    const browsed = yield* browsedResults(request).pipe(
      bugsReported('Reading the saved athlete results hit a bug'),
      Effect.catch(() => Effect.succeed(null)),
    );
    if (browsed) return yield* change(rowsShown(browsed.rows, 'saved', browsed.details));
    const downloaded = yield* cachedAthleteResults(request.name).pipe(
      Effect.map((rows) => rowsForRequest(rows, request)),
      bugsReported('Reading the downloaded athlete results hit a bug'),
      Effect.catch(() => Effect.succeed([])),
    );
    if (downloaded.length > 0) yield* change(rowsShown(downloaded, 'offline', null));
  });

  const answerShown = Effect.fnUntraced(function* (shown: ShownResults) {
    setWithinLimit(answered, key, shown, ANSWERED_PAGES_LIMIT);
    yield* change({ ...shown, loadOutcome: 'shown' });
  });

  const answerRead = Effect.fnUntraced(function* (answer: AthleteLookup, keepsForOffline: boolean) {
    if (answer.kind === 'choose') return yield* answerShown(choiceShown(answer));
    const { rows, lifter, prs, yearBests } = answer;
    const source = yield* sourceOnScreen;
    if (rows.length === 0 && source !== null) return yield* change({ loading: false, loadOutcome: keptOutcome(source) });
    const details = { lifter, prs, yearBests };
    yield* answerShown(rowsShown(rows, 'api', details));
    if (rows.length === 0 || !keepsForOffline) return;
    yield* browsedResultsSaved(request, rows, details).pipe(
      bugsAsFailures,
      Effect.catch(logged('Could not keep the athlete results for offline', 'warn')),
      Effect.forkDetach,
    );
  });

  const requestFailed = Effect.fnUntraced(function* (failure: unknown) {
    const source = yield* sourceOnScreen;
    if (source !== null) return yield* change({ loading: false, loadOutcome: keptOutcome(source) });
    yield* logged('Error fetching athlete results:')(failure);
    yield* change({ loading: false, loadError: caught(thrownError(failure)).message, loadOutcome: 'failed' });
  });

  return {
    view,
    loaded: Effect.fnUntraced(function* ({ keepsForOffline }) {
      const page = answered.get(key);
      yield* Atom.update(view, (current) => loadStarted(page ?? (current.rowsSource === null ? NOTHING_SHOWN : current)));
      if (page?.choice) return;

      const asked = athleteLookup(request, getHistoryCutoffDate(YEAR_BESTS_YEARS)).pipe(bugsReported('Asking for the athlete results hit a bug'), Effect.result);
      const asking = yield* Effect.forkChild(asked, { startImmediately: true });
      if ((yield* sourceOnScreen) === null) yield* savedCopyShown;
      const answer = yield* Fiber.join(asking);
      yield* Result.isSuccess(answer) ? answerRead(answer.success, keepsForOffline) : requestFailed(answer.failure);
    }),
  };
}
