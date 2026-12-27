import * as Effect from 'effect/Effect';

import { MeetName } from '@/data/types/meet';
import { type ApiSavedSession, savedSessionRows } from '@/lib/api/saved-sessions-api';
import { MeetCalApiError, MeetCalApiTimeoutError } from '@/lib/api/meetcal-api';
import { inTurn } from '@/lib/data/write-chain';
import { loggedAs } from '@/lib/device-storage';
import { attempting, bugsAsFailures, thrownError } from '@/lib/effects';
import { devLog, devWarn } from '@/lib/logger';
import { readOldFormat } from '@/lib/old-formats';
import {
  currentDeliverySeq,
  deliveriesSince,
  lostSessionsRequeued,
  mergeServerSessions,
  mustRefetchSince,
  preOutboxSessionsAdopted,
  preOutboxSessionsIdentified,
  preOutboxSessionsSettled,
  settledWithServerList,
  storedOutbox,
} from '@/lib/saved-sessions-outbox';
import { type SavedSessionsActionDeps, sessionsRecovered } from '@/lib/saved-sessions-actions';
import {
  type SavedSession,
  type SavedSessionsStore,
  storedSessionsRemoved,
  storedSessionsShown,
} from '@/lib/saved-sessions-store';
import { describeTokenClaims, tokenBelongsTo } from '@/lib/token-claims';
import { resolveWeighInTime } from '@/utils/time';

function newestApiRowPerSession(apiSessions: ApiSavedSession[]): ApiSavedSession[] {
  const newest = new Map<string, ApiSavedSession>();
  for (const row of apiSessions) {
    const kept = newest.get(row.session_id);
    if (kept === undefined || row.updated_at > kept.updated_at) newest.set(row.session_id, row);
  }
  return [...newest.values()];
}

export function sessionsFromApi(apiSessions: ApiSavedSession[]): SavedSession[] {
  return newestApiRowPerSession(apiSessions).map(s => ({
    id: s.session_id,
    meet: s.meet as MeetName,
    sessionNumber: s.session_number,
    platform: s.platform,
    weightClass: s.weight_class ?? '',
    startTime: s.start_time ?? '',
    weighInTime: resolveWeighInTime(s.start_time, null),
    date: s.date ?? '',
    notes: s.notes ?? undefined,
    athleteNames: s.athlete_names,
  }));
}

export function savedSessionsLoadKey(userId: string | null | undefined, verified: boolean): string {
  return `${userId ?? ''}:${verified ? 'verified' : 'cached'}`;
}

export interface LoadChain {
  run(key: string, task: () => Promise<void>, options?: { fresh?: boolean }): Promise<void>;
}

interface QueuedLoad {
  key: string;
  task: () => Promise<void>;
  done: Promise<void>;
  settle: (result: Promise<void>) => void;
}

function queuedLoad(key: string, task: () => Promise<void>): QueuedLoad {
  let settle: QueuedLoad['settle'] = () => {};
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { key, task, done, settle };
}

export function createLoadChain(): LoadChain {
  const waiting: QueuedLoad[] = [];
  let running: QueuedLoad | null = null;
  const runWaiting = async () => {
    while (waiting.length > 0) {
      const load = waiting.shift()!;
      running = load;
      const result = load.task();
      await result.catch(() => undefined);
      running = null;
      load.settle(result);
    }
  };
  return {
    run(key, task, options) {
      const last = waiting.at(-1) ?? running;
      if (last?.key === key && (last !== running || !options?.fresh)) return last.done;
      const repeated = waiting.findIndex((load) => load.key === key);
      const load = waiting.splice(repeated, repeated < 0 ? 0 : 1)[0] ?? queuedLoad(key, task);
      load.task = task;
      waiting.push(load);
      if (!running) void runWaiting();
      return load.done;
    },
  };
}

const SAVED_SESSIONS_REFRESH_MIN_INTERVAL_MS = 60_000;

export interface RefreshThrottle {
  markRun(): void;
  shouldRun(): boolean;
}

export function createRefreshThrottle(
  minIntervalMs: number = SAVED_SESSIONS_REFRESH_MIN_INTERVAL_MS,
  now: () => number = Date.now,
): RefreshThrottle {
  let lastRunAt: number | null = null;
  return {
    markRun() {
      lastRunAt = now();
    },
    shouldRun() {
      if (lastRunAt === null) return true;
      const elapsed = now() - lastRunAt;
      return elapsed < 0 || elapsed >= minIntervalMs;
    },
  };
}

export const MAX_RECONCILE_FETCHES = 3;

export interface LoadSavedSessionsDeps extends SavedSessionsActionDeps {
  verified: boolean;
  store: SavedSessionsStore;
  getToken: () => Promise<string | null>;
  refreshPendingCount: (syncExpected?: boolean) => Effect.Effect<void>;
  pruneStartedSessions: Effect.Effect<void, Error>;
  setIsLoading: (isLoading: boolean) => void;
  setAuthExpired: (authExpired: boolean) => void;
  setSyncFailed: (syncFailed: boolean) => void;
}

type SettleDeps = Pick<LoadSavedSessionsDeps, 'getToken' | 'queue' | 'readStoredSessions' | 'store'>;

const storedIdentified = Effect.fnUntraced(function* (deps: SettleDeps, userId: string) {
  yield* preOutboxSessionsIdentified(userId, yield* deps.readStoredSessions(true));
});

const storedAdopted = Effect.fnUntraced(function* (deps: SettleDeps, userId: string, serverIsEmpty: boolean) {
  const stored = yield* deps.readStoredSessions(true);
  if (!deps.store.isActive(userId)) return false;
  yield* preOutboxSessionsAdopted(userId, serverIsEmpty, stored);
  return true;
});

const settled = Effect.fnUntraced(function* (deps: SettleDeps, userId: string) {
  if (yield* preOutboxSessionsSettled(userId)) return true;
  yield* inTurn(deps.queue.run, storedIdentified(deps, userId));
  if (yield* preOutboxSessionsSettled(userId)) return true;
  const token = yield* attempting(deps.getToken);
  if (!token || !tokenBelongsTo(token, userId)) return false;
  const serverIsEmpty = (yield* savedSessionRows(token)).length === 0;
  return yield* inTurn(deps.queue.run, storedAdopted(deps, userId, serverIsEmpty));
});

export const storedSessionsSettled = (deps: SettleDeps, userId: string) =>
  readOldFormat('savedSessionsBeforeTheOutbox', () => settled(deps, userId));

const ownToken = Effect.fnUntraced(function* (deps: LoadSavedSessionsDeps, userId: string) {
  const token = yield* attempting(deps.getToken).pipe(
    Effect.catch(loggedAs(undefined, 'Saved sessions: Clerk getToken() failed; keeping local sessions')),
  );
  if (token === undefined || !deps.store.isActive(userId)) return null;
  if (!token) {
    devLog('Saved sessions: no Clerk token; keeping local sessions');
    return null;
  }
  if (tokenBelongsTo(token, userId)) return token;
  devLog('Saved sessions: token is for another user; keeping local sessions');
  return null;
});

const listFetched = (token: string) =>
  savedSessionRows(token).pipe(
    Effect.tapError((failure) =>
      Effect.sync(() => {
        if (failure instanceof MeetCalApiError && failure.status === 401) {
          devWarn('Saved sessions: API rejected the sign-in token (401)', describeTokenClaims(token));
        }
      }),
    ),
  );

const reconciledWithServer = Effect.fnUntraced(function* (deps: LoadSavedSessionsDeps, userId: string) {
  const isCurrent = () => deps.store.isActive(userId);

  const token = yield* ownToken(deps, userId);
  if (!token) return false;

  const flush = yield* deps.syncOutbox();
  if (!isCurrent() || !flush || flush.authExpired) return false;

  let merged = false;
  for (let fetches = 0; fetches < MAX_RECONCILE_FETCHES && !merged; fetches += 1) {
    const fetchStartedAt = currentDeliverySeq();
    const apiSessions = yield* listFetched(token);
    if (!isCurrent()) return false;
    deps.setAuthExpired(false);
    deps.setSyncFailed(false);

    const answer = yield* inTurn(deps.queue.run, fetchedListMerged(deps, userId, sessionsFromApi(apiSessions), fetchStartedAt));
    if (answer.requeued) yield* deps.syncOutbox();
    if (!isCurrent()) return false;
    merged = answer.merged && !mustRefetchSince(userId, fetchStartedAt);
  }
  if (!merged) {
    devWarn('Saved sessions: the list changed repeatedly while it was being read; keeping local sessions');
    deps.setSyncFailed(true);
  }
  yield* deps.refreshPendingCount();
  return true;
});

const fetchedListMerged = Effect.fnUntraced(function* (
  deps: LoadSavedSessionsDeps,
  userId: string,
  serverSessions: SavedSession[],
  fetchStartedAt: number,
) {
  const isCurrent = () => deps.store.isActive(userId);
  const stale = { merged: false, requeued: false };
  if (!isCurrent()) return stale;
  const stored = yield* sessionsRecovered(deps, userId, true);
  let outbox = yield* storedOutbox(userId);
  const requeued = outbox.lostChanges === true;
  if (requeued) {
    const onServer = new Set(serverSessions.map(({ id }) => id));
    yield* lostSessionsRequeued(userId, stored.filter(({ id }) => !onServer.has(id)));
    outbox = yield* storedOutbox(userId);
  }
  if (mustRefetchSince(userId, fetchStartedAt)) return { merged: false, requeued };
  const merged = mergeServerSessions(serverSessions, outbox, deliveriesSince(userId, fetchStartedAt));
  if (!isCurrent()) return stale;
  if (merged.length === 0) yield* storedSessionsRemoved(deps.store, userId);
  else yield* deps.commitSessions(merged);
  yield* settledWithServerList(userId, outbox, serverSessions);
  return { merged: true, requeued };
});

function reportLoadFailure(
  error: unknown,
  deps: Pick<LoadSavedSessionsDeps, 'setAuthExpired' | 'setSyncFailed'>,
): void {
  console.error('Error loading saved sessions:', error);
  deps.setSyncFailed(true);

  if (error instanceof MeetCalApiTimeoutError) {
    console.error('Saved sessions request timed out, falling back to local storage');
  } else if (error instanceof MeetCalApiError) {
    console.error('Saved sessions request rejected, falling back to local storage', {
      status: error.status,
    });
    if (error.status === 401) deps.setAuthExpired(true);
  } else {
    console.error('Network or storage failure, falling back to local storage');
  }
}

const storedListShown = Effect.fnUntraced(function* (deps: LoadSavedSessionsDeps, userId: string) {
  const localSessions = yield* sessionsRecovered(deps, userId, true);
  if (!deps.store.isActive(userId)) return;
  deps.store.publish(localSessions);
  yield* readOldFormat('savedSessionsBeforeTheOutbox', () => preOutboxSessionsIdentified(userId, localSessions));
});

const loadRun = Effect.fnUntraced(function* (deps: LoadSavedSessionsDeps, userId: string) {
  const isCurrent = () => deps.store.isActive(userId);
  yield* inTurn(deps.queue.run, storedListShown(deps, userId));
  if (!isCurrent()) return;
  yield* deps.refreshPendingCount(deps.verified);

  if (deps.verified && !(yield* reconciledWithServer(deps, userId))) {
    if (isCurrent()) deps.setSyncFailed(true);
    yield* deps.refreshPendingCount();
    return;
  }

  if (isCurrent()) yield* deps.pruneStartedSessions;
});

const recoveredOrStored = (deps: LoadSavedSessionsDeps, userId: string) =>
  sessionsRecovered(deps, userId, true).pipe(
    bugsAsFailures,
    Effect.catch((failure) => {
      const isListed = deps.store.cache.owner === userId;
      return isListed || !deps.unconfirmedEdits.has(userId) ? Effect.fail(failure) : deps.readStoredSessions(true);
    }),
  );

const loadFallenBack = Effect.fnUntraced(function* (deps: LoadSavedSessionsDeps, userId: string, failure: Error) {
  if (!deps.store.isActive(userId)) return;
  reportLoadFailure(thrownError(failure), deps);
  yield* inTurn(deps.queue.run, storedSessionsShown(deps.store, userId, recoveredOrStored(deps, userId)));
});

export const savedSessionsLoaded = Effect.fnUntraced(function* (deps: LoadSavedSessionsDeps) {
  const { userId, store } = deps;
  if (!userId) {
    store.publish([]);
    deps.setIsLoading(false);
    return;
  }
  if (!store.isActive(userId)) return;

  deps.setIsLoading(true);
  yield* loadRun(deps, userId).pipe(
    bugsAsFailures,
    Effect.catch((failure) => loadFallenBack(deps, userId, failure)),
    Effect.ensuring(
      Effect.sync(() => {
        if (store.isActive(userId)) deps.setIsLoading(false);
      }),
    ),
  );
});
