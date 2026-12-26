import * as Effect from 'effect/Effect';

import { isRecord } from '@/lib/is-record';
import { MeetName } from '@/data/types/meet';
import { normalizeAthleteName } from '@/lib/athletes';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { decoding, logged, loggedAs, removeStored, storedText, storeJson, type StorageFailed } from '@/lib/device-storage';
import { readOldFormat } from '@/lib/old-formats';
import { recordedDownloads } from './meet-downloads-registry';
import { storeUpdatedInTurn } from './offline-store-index';

const HISTORY_SYNCED_AT_KEY = '@meet_history_synced_at_v1';

export const HISTORY_REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const HISTORY_PENDING_KEY = '@meet_history_pending_v1';

type PendingHistory = { names: string[]; since: number; full?: boolean };

const historyStateWrites = createWriteChain();

function parseRecord(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseSyncedAt(raw: string | null): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [meet, value] of Object.entries(parseRecord(raw))) {
    if (typeof value === 'number' && Number.isFinite(value)) out[meet] = value;
  }
  return out;
}

const storedSyncedAt = storedText(HISTORY_SYNCED_AT_KEY).pipe(Effect.map(parseSyncedAt));

export const historySyncedAt = storedSyncedAt.pipe(Effect.catch(() => Effect.succeed<Record<string, number>>({})));

export function pruneHistorySyncedAt(
  stamps: Record<string, number>,
  now: number,
): Record<string, number> {
  const kept: Record<string, number> = {};
  for (const [meet, syncedAt] of Object.entries(stamps)) {
    if (now - syncedAt < HISTORY_REFRESH_TTL_MS) kept[meet] = syncedAt;
  }
  return kept;
}

const syncMarked = Effect.fnUntraced(function* (meet: MeetName) {
  const now = Date.now();
  const stamps = pruneHistorySyncedAt(yield* storedSyncedAt, now);
  stamps[meet] = now;
  yield* storeJson(HISTORY_SYNCED_AT_KEY, stamps);
});

export const historySynced = (meet: MeetName) =>
  inTurn(historyStateWrites, syncMarked(meet)).pipe(Effect.catch(logged('Could not record athlete history sync time:', 'warn')));

function parsePendingHistory(raw: string): Record<string, PendingHistory> {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error('The stored pending athlete history is not a list of meets');
  const out: Record<string, PendingHistory> = {};
  for (const [meet, entry] of Object.entries(parsed)) {
    if (!isRecord(entry) || !Array.isArray(entry.names)) continue;
    if (typeof entry.since !== 'number' || !Number.isFinite(entry.since)) continue;
    const names = entry.names.filter((name): name is string => typeof name === 'string' && name.length > 0);
    out[meet] = { names, since: entry.since, full: entry.full !== false };
  }
  return out;
}

export const storedPendingHistory = storedText(HISTORY_PENDING_KEY).pipe(
  Effect.flatMap((raw) => decoding(() => (raw ? parsePendingHistory(raw) : {}))),
);

const downloadsWithoutPackageIncomplete = readOldFormat('downloadsInSeparateCopies', () =>
  recordedDownloads.pipe(
    Effect.flatMap((downloads) =>
      storeUpdatedInTurn(({ meets }) => {
        for (const { meet } of downloads) {
          const entry = meets[meet];
          if (entry && entry.packageSyncedAt === undefined) entry.packageSyncedAt = 0;
        }
      }),
    ),
  ),
);

const pendingHistoryToChange = storedPendingHistory.pipe(
  Effect.catchTag('StoredUnreadable', (failure) =>
    logged('Every meet downloads its athlete history again, since the pending list is damaged:', 'warn')(failure).pipe(
      Effect.andThen(downloadsWithoutPackageIncomplete),
      Effect.andThen(removeStored(HISTORY_SYNCED_AT_KEY, HISTORY_PENDING_KEY)),
      Effect.as<Record<string, PendingHistory>>({}),
    ),
  ),
);

export const pendingHistory = storedPendingHistory.pipe(Effect.catch(() => Effect.succeed('unreadable' as const)));

export function prunePendingHistory(
  pending: Record<string, PendingHistory>,
  now: number,
): Record<string, PendingHistory> {
  const kept: Record<string, PendingHistory> = {};
  for (const [meet, entry] of Object.entries(pending)) {
    if (now - entry.since < HISTORY_REFRESH_TTL_MS) kept[meet] = entry;
  }
  return kept;
}

const recorded = (change: Effect.Effect<void, StorageFailed>) =>
  inTurn(historyStateWrites, change).pipe(
    Effect.as(true),
    Effect.catch(loggedAs(false, 'Could not record pending athlete history:', 'warn')),
  );

const pendingReplaced = Effect.fnUntraced(function* (meet: MeetName, entry: PendingHistory | null) {
  const current = yield* pendingHistoryToChange;
  if (entry === null && !current[meet]) return;
  const next = prunePendingHistory(current, Date.now());
  if (entry === null) delete next[meet];
  else next[meet] = { names: entry.names, since: entry.since, ...(entry.full === false ? { full: false } : {}) };
  yield* storeJson(HISTORY_PENDING_KEY, next);
});

export const pendingHistorySaved = (meet: MeetName, entry: PendingHistory | null) => recorded(pendingReplaced(meet, entry));

const pendingNamesAdded = Effect.fnUntraced(function* (meet: MeetName, names: readonly string[]) {
  const now = Date.now();
  const next = prunePendingHistory(yield* pendingHistoryToChange, now);
  const current = next[meet];
  const merged = Array.from(new Set([...(current?.names ?? []), ...names]));
  const full = current ? current.full !== false : false;
  next[meet] = { names: merged, since: current?.since ?? now, ...(full ? {} : { full: false }) };
  yield* storeJson(HISTORY_PENDING_KEY, next);
});

export const pendingNamesSaved = (meet: MeetName, names: readonly string[]) =>
  names.length === 0 ? Effect.succeed(true) : recorded(pendingNamesAdded(meet, names));

export const historyStateForgotten = inTurn(historyStateWrites, removeStored(HISTORY_SYNCED_AT_KEY, HISTORY_PENDING_KEY));

export const historyDownloadPlanned = Effect.fnUntraced(function* <E>(input: {
  rosterNames: readonly string[];
  missingNames: Effect.Effect<string[], E>;
  pending: PendingHistory | undefined;
  syncedAt: number;
  packageChanged: boolean;
  changedNames?: readonly string[] | null;
  force: boolean;
  now: number;
}) {
  const { rosterNames, pending, now } = input;
  const changedNames = input.packageChanged ? input.changedNames ?? null : null;
  const wholeRoster = { names: [...rosterNames], fullRefresh: true, since: now, track: true };
  if (input.force || (input.packageChanged && changedNames === null)) return wholeRoster;

  const rosterByName = new Map(rosterNames.map((name) => [normalizeAthleteName(name), name]));
  const addOnRoster = (into: Set<string>, names: readonly string[]) => {
    for (const name of names) {
      const onRoster = rosterByName.get(normalizeAthleteName(name));
      if (onRoster) into.add(onRoster);
    }
  };

  const fullSyncDue = now - input.syncedAt >= HISTORY_REFRESH_TTL_MS;
  if (
    pending &&
    now - pending.since < HISTORY_REFRESH_TTL_MS &&
    (pending.full !== false || !fullSyncDue)
  ) {
    const names = new Set<string>();
    addOnRoster(names, pending.names);
    addOnRoster(names, changedNames ?? []);
    for (const name of yield* input.missingNames) names.add(name);
    return { names: Array.from(names), fullRefresh: pending.full !== false, since: pending.since, track: true };
  }
  if (fullSyncDue) return wholeRoster;
  if (changedNames !== null) {
    const names = new Set<string>();
    addOnRoster(names, changedNames);
    for (const name of yield* input.missingNames) names.add(name);
    return { names: Array.from(names), fullRefresh: false, since: now, track: true };
  }
  return { names: yield* input.missingNames, fullRefresh: false, since: now, track: false };
});
