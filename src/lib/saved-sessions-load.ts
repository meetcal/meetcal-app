import { MeetName } from '@/data/types/meet';
import { type ApiSavedSession, fetchSavedSessions } from '@/lib/api/saved-sessions-api';
import { MeetCalApiError, MeetCalApiTimeoutError } from '@/lib/api/meetcal-api';
import { devLog, devWarn } from '@/lib/logger';
import { readOldFormat } from '@/lib/old-formats';
import {
  adoptPreOutboxSessions,
  currentDeliverySeq,
  deliveriesSince,
  describeTokenClaims,
  type FlushResult,
  mergeServerSessions,
  readOutbox,
  mustRefetchSince,
  tokenBelongsTo,
} from '@/lib/saved-sessions-outbox';
import type { SerialQueue } from '@/lib/saved-sessions-queue';
import {
  reloadStoredSessionsFallback,
  removeStoredSessions,
  type SavedSession,
  type SavedSessionsStore,
} from '@/lib/saved-sessions-store';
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

export function createLoadChain(): LoadChain {
  let current: { key: string; promise: Promise<void> } | null = null;
  return {
    run(key, task, options) {
      const running = current;
      if (running && running.key === key && !options?.fresh) return running.promise;
      const previous = running?.promise ?? Promise.resolve();
      const promise = previous.catch(() => undefined).then(() => task());
      const entry = { key, promise };
      current = entry;
      const release = () => {
        if (current === entry) current = null;
      };
      promise.then(release, release);
      return promise;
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

export interface LoadSavedSessionsDeps {
  userId: string | null;
  verified: boolean;
  store: SavedSessionsStore;
  queue: SerialQueue;
  getToken: () => Promise<string | null>;
  readStoredSessions: (forceStorageRead?: boolean) => Promise<SavedSession[]>;
  commitSessions: (nextSessions: SavedSession[]) => Promise<void>;
  refreshPendingCount: () => Promise<void>;
  syncOutbox: () => Promise<FlushResult | null>;
  pruneStartedSessions: () => Promise<void>;
  setIsLoading: (isLoading: boolean) => void;
  setAuthExpired: (authExpired: boolean) => void;
  setSyncFailed: (syncFailed: boolean) => void;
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
    deps.setSyncFailed(true);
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
  if (!isCurrent() || flush?.authExpired) return false;

  let adopted = 0;
  let merged = false;
  for (let fetches = 0; fetches < MAX_RECONCILE_FETCHES && !merged; fetches += 1) {
    const fetchStartedAt = currentDeliverySeq();
    let apiSessions: Awaited<ReturnType<typeof fetchSavedSessions>>;
    try {
      apiSessions = await fetchSavedSessions(token);
    } catch (error) {
      if (error instanceof MeetCalApiError && error.status === 401) {
        devWarn('Saved sessions: API rejected the sign-in token (401)', describeTokenClaims(token));
      }
      throw error;
    }
    if (!isCurrent()) return false;
    deps.setAuthExpired(false);
    deps.setSyncFailed(false);

    const merge = await mergeFetchedList(deps, userId, sessionsFromApi(apiSessions), fetchStartedAt);
    adopted += merge.adopted;
    if (!isCurrent()) return false;
    merged = merge.merged;
  }
  if (!merged) {
    devWarn('Saved sessions: the list changed repeatedly while it was being read; keeping local sessions');
    deps.setSyncFailed(true);
  }
  if (adopted > 0) await deps.syncOutbox();
  await deps.refreshPendingCount();
  return true;
}

async function mergeFetchedList(
  deps: LoadSavedSessionsDeps,
  userId: string,
  serverSessions: SavedSession[],
  fetchStartedAt: number,
): Promise<{ adopted: number; merged: boolean }> {
  const isCurrent = () => deps.store.isActive(userId);
  return deps.queue.run(async () => {
    if (!isCurrent()) return { adopted: 0, merged: false };
    if (mustRefetchSince(userId, fetchStartedAt)) return { adopted: 0, merged: false };
    const currentLocal = await deps.readStoredSessions(true);
    const adopted = await readOldFormat('savedSessionsBeforeTheOutbox', () =>
      adoptPreOutboxSessions(userId, serverSessions.length === 0, currentLocal),
    );
    const outbox = await readOutbox(userId);
    if (mustRefetchSince(userId, fetchStartedAt)) return { adopted, merged: false };
    const merged = mergeServerSessions(
      serverSessions,
      outbox,
      deliveriesSince(userId, fetchStartedAt),
    );
    if (!isCurrent()) return { adopted, merged: false };
    if (merged.length === 0) {
      await removeStoredSessions(deps.store, userId);
    } else {
      await deps.commitSessions(merged);
    }
    return { adopted, merged: true };
  });
}

function reportLoadFailure(
  error: unknown,
  deps: Pick<LoadSavedSessionsDeps, 'setAuthExpired' | 'setSyncFailed'>,
): void {
  console.error('Error loading saved sessions:', error);

  if (error instanceof MeetCalApiTimeoutError) {
    console.error('Saved sessions request timed out, falling back to local storage');
    deps.setSyncFailed(true);
  } else if (error instanceof MeetCalApiError) {
    console.error('Saved sessions request rejected, falling back to local storage', {
      status: error.status,
    });
    if (error.status === 401) deps.setAuthExpired(true);
    else deps.setSyncFailed(true);
  } else {
    console.error('Network or storage failure, falling back to local storage');
    deps.setSyncFailed(true);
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

  deps.setIsLoading(true);
  try {
    const localSessions = await deps.readStoredSessions(true);
    if (!isCurrent()) return;
    store.publish(localSessions);
    await deps.refreshPendingCount();

    if (deps.verified && !(await reconcileWithServer(deps, userId))) return;

    if (isCurrent()) await deps.pruneStartedSessions();
  } catch (error) {
    if (!isCurrent()) return;
    reportLoadFailure(error, deps);
    await reloadStoredSessionsFallback(store, userId);
  } finally {
    if (isCurrent()) deps.setIsLoading(false);
  }
}
