import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { MeetName } from '@/data/types/meet';
import type { AthleteMeetResult } from '@/data/types/athletes';
import { normalizeAthleteName, rosterMembers, type RosterMembers, uniqueAthleteNames } from '@/lib/athletes';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { athleteHistoriesSaved, namesWithoutHistory, type AthleteHistoryEntry } from '@/lib/database/athlete-history-store';
import { athleteBestsSaved, namesWithOwnBestsDue, type SavedBests } from '@/lib/database/athlete-bests-store';
import { countedRowsOfMember } from '@/lib/athlete-results-route';
import { deriveDownloadedBests } from '@/lib/year-bests';
import { CONVEX_TRANSIENT_MESSAGE } from '@/lib/api/transport';
import { NAMES_QUERY_CHUNK_SIZE, resultsByNames } from '@/lib/api/results-api';
import { MeetCalApiError, type ReadFailure } from '@/lib/api/meetcal-api';
import { thrownError } from '@/lib/effects';
import { SubscriptionUnchecked } from '@/lib/subscription-unchecked';
import { storedAthletes } from './meet-data-reads';
import { downloadedMeetIds } from './meet-downloads-registry';
import { fullPrefetchRequests, type StillWanted } from './prefetch-requests';
import { historyDownloadPlanned, historySynced, historySyncedAt, pendingHistory, pendingHistorySaved } from './history-download-state';

const HISTORY_DOWNLOAD_BATCH_SIZE = NAMES_QUERY_CHUNK_SIZE;

export const HISTORY_DEFERRED_RETRY_DELAY_MS = 1000;

export type DownloadOutcome = 'saved' | 'failed' | 'unchecked';

export const failedOutcome = (error: unknown): DownloadOutcome => (error instanceof SubscriptionUnchecked ? 'unchecked' : 'failed');

const gotNoAnswer = (failure: ReadFailure) => !(failure instanceof MeetCalApiError) && !CONVEX_TRANSIENT_MESSAGE.test(failure.message);

const batchFailureLogged = (meet: MeetName, batch: readonly string[], error: unknown) =>
  Effect.sync(() =>
    console.error('Prefetch athlete history batch failed:', { meet, batchSize: batch.length, error }),
  );

function historiesOf(batch: readonly string[], rows: readonly AthleteMeetResult[]): AthleteHistoryEntry[] {
  const resultsByName = new Map<string, AthleteMeetResult[]>();
  for (const row of rows) {
    const key = normalizeAthleteName(row.name);
    const existing = resultsByName.get(key);
    if (existing) {
      existing.push(row);
    } else {
      resultsByName.set(key, [row]);
    }
  }
  return batch.map((name) => ({ name, results: resultsByName.get(normalizeAthleteName(name)) ?? [] }));
}

function rosterBests(histories: readonly AthleteHistoryEntry[], roster: RosterMembers): SavedBests[] {
  return histories.flatMap(({ name, results }) =>
    Array.from(roster.get(normalizeAthleteName(name)) ?? [], (memberId): SavedBests => {
      const own = countedRowsOfMember(results, name, memberId);
      return { owner: { name, memberId }, bests: deriveDownloadedBests(own), own: own.length < results.length };
    }),
  );
}

const historyWrites = createWriteChain();
const activeBatches = new Set<Set<string>>();

const currentHistoriesSaved = Effect.fnUntraced(function* (current: Set<string>, entries: AthleteHistoryEntry[], roster: RosterMembers) {
  const wanted = entries.filter(({ name }) => current.has(normalizeAthleteName(name)));
  if (!wanted.length) return;
  yield* athleteBestsSaved(rosterBests(wanted, roster), 'history');
  yield* athleteHistoriesSaved(wanted);
  for (const earlier of activeBatches) {
    if (earlier === current) break;
    for (const name of current) earlier.delete(name);
  }
});

type BatchPass = { outcome: DownloadOutcome; askAgain: boolean };

const BATCH_FAILED: BatchPass = { outcome: 'failed', askAgain: false };

const batchDownloaded = Effect.fnUntraced(function* (meet: MeetName, batch: readonly string[], roster: RosterMembers, stillWanted: StillWanted) {
  yield* stillWanted;
  const current = new Set(batch.map(normalizeAthleteName));
  activeBatches.add(current);
  yield* Effect.addFinalizer(() => Effect.sync(() => activeBatches.delete(current)));
  const rows = yield* Effect.result(resultsByNames(batch, roster));
  if (Result.isFailure(rows)) {
    const error = thrownError(rows.failure);
    yield* batchFailureLogged(meet, batch, error);
    return { outcome: failedOutcome(error), askAgain: gotNoAnswer(rows.failure) };
  }
  yield* stillWanted;
  const saved = yield* Effect.result(inTurn(historyWrites, currentHistoriesSaved(current, historiesOf(batch, rows.success), roster)));
  if (Result.isSuccess(saved)) return { outcome: 'saved', askAgain: false } satisfies BatchPass;
  yield* batchFailureLogged(meet, batch, thrownError(saved.failure));
  return BATCH_FAILED;
}, (work, meet, batch) =>
  work.pipe(Effect.scoped, Effect.catchDefect((bug) => batchFailureLogged(meet, batch, bug).pipe(Effect.as(BATCH_FAILED)))));

const downloadRoster = Effect.fnUntraced(function* (meet: MeetName, names: readonly string[], stillWanted: StillWanted) {
  const roster = new Map<string, Set<string>>();
  const wanted = new Set(names.map(normalizeAthleteName));
  const downloaded = yield* downloadedMeetIds;
  const meets = new Set([meet, ...downloaded, ...fullPrefetchRequests.keys()]);
  for (const title of meets) {
    yield* stillWanted;
    rosterMembers(yield* storedAthletes(title), roster, wanted);
  }
  return roster;
});

const namesNotDownloaded = Effect.fnUntraced(function* (meet: MeetName, athleteNames: readonly string[], stillWanted: StillWanted) {
  const roster = athleteNames.length > 0 ? yield* downloadRoster(meet, athleteNames, stillWanted) : new Map();
  const failed: string[] = [];
  let outcome: DownloadOutcome = 'saved';
  const deferred: string[][] = [];
  for (let i = 0; i < athleteNames.length; i += HISTORY_DOWNLOAD_BATCH_SIZE) {
    const batch = athleteNames.slice(i, i + HISTORY_DOWNLOAD_BATCH_SIZE);
    const first = yield* batchDownloaded(meet, batch, roster, stillWanted);
    if (first.askAgain) deferred.push(batch);
    else if (first.outcome !== 'saved') {
      failed.push(...batch);
      outcome = first.outcome;
    }
  }
  if (deferred.length > 0) yield* Effect.sleep(HISTORY_DEFERRED_RETRY_DELAY_MS);
  for (const batch of deferred) {
    const second = yield* batchDownloaded(meet, batch, roster, stillWanted);
    if (second.outcome === 'saved') continue;
    failed.push(...batch);
    if (outcome !== 'failed') outcome = second.outcome;
  }
  return { failed, outcome };
});

export interface HistoryPass {
  names: string[];
  fullRefresh: boolean;
  since: number;
  track: boolean;
  hadPending: boolean;
  recorded: boolean;
}

type HistoryPassOptions = { packageChanged: boolean; changedNames?: readonly string[] | null; force: boolean };

const namesToDownload = Effect.fnUntraced(function* (meet: MeetName, rosterNames: readonly string[]) {
  const missing = yield* namesWithoutHistory(rosterNames);
  const due = yield* namesWithOwnBestsDue(yield* storedAthletes(meet));
  return uniqueAthleteNames([...missing, ...due]);
});

export const athleteHistoryPlanned = Effect.fnUntraced(function* (
  meet: MeetName,
  rosterNames: readonly string[],
  options: HistoryPassOptions,
) {
  const [syncedAtByMeet, storedPending] = yield* Effect.all([historySyncedAt, pendingHistory], { concurrency: 'unbounded' });
  const pendingUnreadable = storedPending === 'unreadable';
  const pending = pendingUnreadable ? undefined : storedPending[meet];
  const plan = yield* historyDownloadPlanned({
    rosterNames,
    missingNames: namesToDownload(meet, rosterNames),
    pending,
    syncedAt: syncedAtByMeet[meet] ?? 0,
    packageChanged: options.packageChanged,
    changedNames: options.changedNames,
    force: options.force || pendingUnreadable,
    now: Date.now(),
  });

  const recorded =
    !plan.track ||
    plan.names.length === 0 ||
    (yield* pendingHistorySaved(meet, { names: plan.names, since: plan.since, full: plan.fullRefresh }));
  const pass: HistoryPass = { ...plan, hadPending: pendingUnreadable || Boolean(pending), recorded };
  return pass;
});

export const athleteHistoryDownloaded = Effect.fnUntraced(function* (meet: MeetName, pass: HistoryPass, stillWanted: StillWanted) {
  const { failed, outcome } = yield* namesNotDownloaded(meet, pass.names, stillWanted);
  yield* stillWanted;
  if (failed.length > 0) {
    if (pass.track) yield* pendingHistorySaved(meet, { names: failed, since: pass.since, full: pass.fullRefresh });
    return outcome;
  }
  if (pass.fullRefresh) yield* historySynced(meet);
  if (pass.hadPending || (pass.track && pass.names.length > 0)) yield* pendingHistorySaved(meet, null);
  return outcome;
});
