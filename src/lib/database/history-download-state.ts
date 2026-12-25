import * as Effect from 'effect/Effect';

import { isRecord } from '@/lib/is-record';
import { MeetName } from '@/data/types/meet';
import { normalizeAthleteName } from '@/lib/athletes';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { logged, removeStored, storedText, storeJson, type StorageFailed } from '@/lib/device-storage';
import { promised } from '@/lib/effects';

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

export function readHistorySyncedAt(): Promise<Record<string, number>> {
  return promised(storedSyncedAt.pipe(Effect.catch(() => Effect.succeed({}))));
}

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

export function markHistorySynced(meet: MeetName): Promise<void> {
  return promised(
    inTurn(historyStateWrites, syncMarked(meet)).pipe(Effect.catch(logged('Could not record athlete history sync time:', 'warn'))),
  );
}

function parsePendingHistory(raw: string | null): Record<string, PendingHistory> {
  const out: Record<string, PendingHistory> = {};
  for (const [meet, entry] of Object.entries(parseRecord(raw))) {
    if (!isRecord(entry) || !Array.isArray(entry.names)) continue;
    if (typeof entry.since !== 'number' || !Number.isFinite(entry.since)) continue;
    const names = entry.names.filter((name): name is string => typeof name === 'string' && name.length > 0);
    out[meet] = { names, since: entry.since, full: entry.full !== false };
  }
  return out;
}

const storedPendingHistory = storedText(HISTORY_PENDING_KEY).pipe(Effect.map(parsePendingHistory));

export function readPendingHistory(): Promise<Record<string, PendingHistory> | 'unreadable'> {
  return promised(storedPendingHistory.pipe(Effect.catch(() => Effect.succeed('unreadable' as const))));
}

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

const recorded = (change: Effect.Effect<void, StorageFailed>): Promise<boolean> =>
  promised(
    inTurn(historyStateWrites, change).pipe(
      Effect.as(true),
      Effect.catch((failure) => logged('Could not record pending athlete history:', 'warn')(failure).pipe(Effect.as(false))),
    ),
  );

const pendingReplaced = Effect.fnUntraced(function* (meet: MeetName, entry: PendingHistory | null) {
  const current = yield* storedPendingHistory;
  if (entry === null && !current[meet]) return;
  const next = prunePendingHistory(current, Date.now());
  if (entry === null) delete next[meet];
  else next[meet] = { names: entry.names, since: entry.since, ...(entry.full === false ? { full: false } : {}) };
  yield* storeJson(HISTORY_PENDING_KEY, next);
});

export function writePendingHistory(meet: MeetName, entry: PendingHistory | null): Promise<boolean> {
  return recorded(pendingReplaced(meet, entry));
}

const pendingNamesAdded = Effect.fnUntraced(function* (meet: MeetName, names: readonly string[]) {
  const now = Date.now();
  const next = prunePendingHistory(yield* storedPendingHistory, now);
  const current = next[meet];
  const merged = Array.from(new Set([...(current?.names ?? []), ...names]));
  const full = current ? current.full !== false : false;
  next[meet] = { names: merged, since: current?.since ?? now, ...(full ? {} : { full: false }) };
  yield* storeJson(HISTORY_PENDING_KEY, next);
});

export async function addPendingHistoryNames(meet: MeetName, names: readonly string[]): Promise<boolean> {
  return names.length === 0 || recorded(pendingNamesAdded(meet, names));
}

export function forgetHistoryState(): Promise<void> {
  return promised(
    inTurn(historyStateWrites, Effect.forEach([HISTORY_SYNCED_AT_KEY, HISTORY_PENDING_KEY], removeStored, { discard: true })),
  );
}

export async function planHistoryDownload(input: {
  rosterNames: readonly string[];
  findMissing: (names: readonly string[]) => Promise<string[]>;
  pending: PendingHistory | undefined;
  syncedAt: number;
  packageChanged: boolean;
  changedNames?: readonly string[] | null;
  force: boolean;
  now: number;
}): Promise<{ names: string[]; fullRefresh: boolean; since: number; track: boolean }> {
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
    for (const name of await input.findMissing(rosterNames)) names.add(name);
    return { names: Array.from(names), fullRefresh: pending.full !== false, since: pending.since, track: true };
  }
  if (fullSyncDue) return wholeRoster;
  if (changedNames !== null) {
    const names = new Set<string>();
    addOnRoster(names, changedNames);
    for (const name of await input.findMissing(rosterNames)) names.add(name);
    return { names: Array.from(names), fullRefresh: false, since: now, track: true };
  }
  return { names: await input.findMissing(rosterNames), fullRefresh: false, since: now, track: false };
}
