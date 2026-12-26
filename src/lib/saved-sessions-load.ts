import { MeetName } from '@/data/types/meet';
import { type ApiSavedSession, savedSessionRows } from '@/lib/api/saved-sessions-api';
import { MeetCalApiError, MeetCalApiTimeoutError } from '@/lib/api/meetcal-api';
import { attempting, promised } from '@/lib/effects';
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
import { recoverSessions, type SavedSessionsActionDeps } from '@/lib/saved-sessions-actions';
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
  refreshPendingCount: (syncExpected?: boolean) => Promise<void>;
  pruneStartedSessions: () => Promise<void>;
  setIsLoading: (isLoading: boolean) => void;
  setAuthExpired: (authExpired: boolean) => void;
  setSyncFailed: (syncFailed: boolean) => void;
}

export async function settlePreOutboxSessions(
  deps: Pick<LoadSavedSessionsDeps, 'getToken' | 'queue' | 'readStoredSessions' | 'store'>,
  userId: string,
): Promise<boolean> {
  return readOldFormat('savedSessionsBeforeTheOutbox', async () => {
    if (await promised(preOutboxSessionsSettled(userId))) return true;
    await deps.queue.run(async () => promised(preOutboxSessionsIdentified(userId, await deps.readStoredSessions(true))));
    if (await promised(preOutboxSessionsSettled(userId))) return true;
    const token = await deps.getToken();
    if (!token || !tokenBelongsTo(token, userId)) return false;
    const serverIsEmpty = (await promised(savedSessionRows(token))).length === 0;
    return deps.queue.run(async () => {
      const stored = await deps.readStoredSessions(true);
      if (!deps.store.isActive(userId)) return false;
      await promised(preOutboxSessionsAdopted(userId, serverIsEmpty, stored));
      return true;
    });
  });
}

async function reconcileWithServer(
  deps: LoadSavedSessionsDeps,
  userId: string,
): Promise<boolean> {
  const isCurrent = () => deps.store.isActive(userId);

  let token: string | null;
  try {
    token = await deps.getToken();
  } catch (tokenError) {
    console.error(
      'Saved sessions: Clerk getToken() failed; keeping local sessions',
      tokenError,
    );
    return false;
  }
  if (!isCurrent()) return false;
  if (!token) {
    devLog('Saved sessions: no Clerk token; keeping local sessions');
    return false;
  }
  if (!tokenBelongsTo(token, userId)) {
    devLog('Saved sessions: token is for another user; keeping local sessions');
    return false;
  }

  const flush = await deps.syncOutbox();
  if (!isCurrent() || !flush || flush.authExpired) return false;

  let merged = false;
  for (let fetches = 0; fetches < MAX_RECONCILE_FETCHES && !merged; fetches += 1) {
    const fetchStartedAt = currentDeliverySeq();
    let apiSessions: ApiSavedSession[];
    try {
      apiSessions = await promised(savedSessionRows(token));
    } catch (error) {
      if (error instanceof MeetCalApiError && error.status === 401) {
        devWarn('Saved sessions: API rejected the sign-in token (401)', describeTokenClaims(token));
      }
      throw error;
    }
    if (!isCurrent()) return false;
    deps.setAuthExpired(false);
    deps.setSyncFailed(false);

    const answer = await mergeFetchedList(deps, userId, sessionsFromApi(apiSessions), fetchStartedAt);
    if (answer.requeued) await deps.syncOutbox();
    if (!isCurrent()) return false;
    merged = answer.merged && !mustRefetchSince(userId, fetchStartedAt);
  }
  if (!merged) {
    devWarn('Saved sessions: the list changed repeatedly while it was being read; keeping local sessions');
    deps.setSyncFailed(true);
  }
  await deps.refreshPendingCount();
  return true;
}

async function mergeFetchedList(
  deps: LoadSavedSessionsDeps,
  userId: string,
  serverSessions: SavedSession[],
  fetchStartedAt: number,
): Promise<{ merged: boolean; requeued: boolean }> {
  const isCurrent = () => deps.store.isActive(userId);
  const stale = { merged: false, requeued: false };
  return deps.queue.run(async () => {
    if (!isCurrent()) return stale;
    const stored = await recoverSessions(deps, userId, true);
    let outbox = await promised(storedOutbox(userId));
    const requeued = outbox.lostChanges === true;
    if (requeued) {
      const onServer = new Set(serverSessions.map(({ id }) => id));
      await promised(lostSessionsRequeued(userId, stored.filter(({ id }) => !onServer.has(id))));
      outbox = await promised(storedOutbox(userId));
    }
    if (mustRefetchSince(userId, fetchStartedAt)) return { merged: false, requeued };
    const merged = mergeServerSessions(
      serverSessions,
      outbox,
      deliveriesSince(userId, fetchStartedAt),
    );
    if (!isCurrent()) return stale;
    if (merged.length === 0) {
      await promised(storedSessionsRemoved(deps.store, userId));
    } else {
      await deps.commitSessions(merged);
    }
    await promised(settledWithServerList(userId, outbox, serverSessions));
    return { merged: true, requeued };
  });
}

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

export async function loadSavedSessionsFor(deps: LoadSavedSessionsDeps): Promise<void> {
  const { userId, store } = deps;
  if (!userId) {
    store.publish([]);
    deps.setIsLoading(false);
    return;
  }
  const isCurrent = () => store.isActive(userId);
  if (!isCurrent()) return;

  deps.setIsLoading(true);
  try {
    await deps.queue.run(async () => {
      const localSessions = await recoverSessions(deps, userId, true);
      if (!isCurrent()) return;
      store.publish(localSessions);
      await readOldFormat('savedSessionsBeforeTheOutbox', () => promised(preOutboxSessionsIdentified(userId, localSessions)));
    });
    if (!isCurrent()) return;
    await deps.refreshPendingCount(deps.verified);

    if (deps.verified && !(await reconcileWithServer(deps, userId))) {
      if (isCurrent()) deps.setSyncFailed(true);
      await deps.refreshPendingCount();
      return;
    }

    if (isCurrent()) await deps.pruneStartedSessions();
  } catch (error) {
    if (!isCurrent()) return;
    reportLoadFailure(error, deps);
    const recovered = attempting(() =>
      recoverSessions(deps, userId, true).catch((recoverError: unknown) => {
        const isListed = store.cache.owner === userId;
        if (isListed || !deps.unconfirmedEdits.has(userId)) throw recoverError;
        return deps.readStoredSessions(true);
      }),
    );
    await deps.queue.run(() => promised(storedSessionsShown(store, userId, recovered)));
  } finally {
    if (isCurrent()) deps.setIsLoading(false);
  }
}
