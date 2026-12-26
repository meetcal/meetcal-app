import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { MeetName } from '@/data/types/meet';
import type { AthleteMeetResult } from '@/data/types/athletes';
import { normalizeAthleteName } from '@/lib/athletes';
import { athleteHistoriesSaved, namesWithoutHistory, type AthleteHistoryEntry } from '@/lib/database/athlete-history-store';
import { CONVEX_TRANSIENT_MESSAGE } from '@/lib/api/transport';
import { NAMES_QUERY_CHUNK_SIZE, resultsByNames } from '@/lib/api/results-api';
import { MeetCalApiError, type ReadFailure } from '@/lib/api/meetcal-api';
import { thrownError } from '@/lib/effects';
import { storedAthletes } from './meet-data-reads';
import { downloadedMeetIds } from './meet-downloads-registry';
import { fullPrefetchRequests, type StillWanted } from './prefetch-requests';
import { historyDownloadPlanned, historySynced, historySyncedAt, pendingHistory, pendingHistorySaved } from './history-download-state';

const HISTORY_DOWNLOAD_BATCH_SIZE = NAMES_QUERY_CHUNK_SIZE;

export const HISTORY_DEFERRED_RETRY_DELAY_MS = 1000;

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

type DownloadRoster = Map<string, Set<string>>;

const batchDownloaded = Effect.fnUntraced(function* (meet: MeetName, batch: readonly string[], roster: DownloadRoster, stillWanted: StillWanted) {
  yield* stillWanted;
  const rows = yield* Effect.result(resultsByNames(batch, roster));
  if (Result.isFailure(rows)) {
    yield* batchFailureLogged(meet, batch, thrownError(rows.failure));
    return gotNoAnswer(rows.failure) ? 'unanswered' : 'failed';
  }
  yield* stillWanted;
  const saved = yield* Effect.result(athleteHistoriesSaved(historiesOf(batch, rows.success)));
  if (Result.isSuccess(saved)) return 'saved';
  yield* batchFailureLogged(meet, batch, thrownError(saved.failure));
  return 'failed';
}, (work, meet, batch) =>
  work.pipe(Effect.catchDefect((bug) => batchFailureLogged(meet, batch, bug).pipe(Effect.as('failed' as const)))));

const downloadRoster = Effect.fnUntraced(function* (meet: MeetName, names: readonly string[], stillWanted: StillWanted) {
  const roster: DownloadRoster = new Map();
  const wanted = new Set(names.map(normalizeAthleteName));
  const downloaded = yield* downloadedMeetIds;
  const meets = new Set([meet, ...downloaded, ...fullPrefetchRequests.keys()]);
  for (const title of meets) {
    yield* stillWanted;
    for (const { name, memberId } of yield* storedAthletes(title)) {
      if (!memberId?.trim()) continue;
      const key = normalizeAthleteName(name);
      if (!wanted.has(key)) continue;
      const ids = roster.get(key) ?? new Set<string>();
      ids.add(memberId);
      roster.set(key, ids);
    }
  }
  return roster;
});

const namesNotDownloaded = Effect.fnUntraced(function* (meet: MeetName, athleteNames: readonly string[], stillWanted: StillWanted) {
  if (!athleteNames.length) return [];
  const roster = yield* downloadRoster(meet, athleteNames, stillWanted);
  const failed: string[] = [];
  const deferred: string[][] = [];
  for (let i = 0; i < athleteNames.length; i += HISTORY_DOWNLOAD_BATCH_SIZE) {
    const batch = athleteNames.slice(i, i + HISTORY_DOWNLOAD_BATCH_SIZE);
    const outcome = yield* batchDownloaded(meet, batch, roster, stillWanted);
    if (outcome === 'unanswered') deferred.push(batch);
    else if (outcome === 'failed') failed.push(...batch);
  }
  if (deferred.length > 0) yield* Effect.sleep(HISTORY_DEFERRED_RETRY_DELAY_MS);
  for (const batch of deferred) {
    if ((yield* batchDownloaded(meet, batch, roster, stillWanted)) !== 'saved') failed.push(...batch);
  }
  return failed;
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
    missingNames: namesWithoutHistory(rosterNames),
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
  const failed = yield* namesNotDownloaded(meet, pass.names, stillWanted);
  yield* stillWanted;
  if (failed.length > 0) {
    if (pass.track) yield* pendingHistorySaved(meet, { names: failed, since: pass.since, full: pass.fullRefresh });
    return false;
  }
  if (pass.fullRefresh) yield* historySynced(meet);
  if (pass.hadPending || (pass.track && pass.names.length > 0)) yield* pendingHistorySaved(meet, null);
  return true;
});
