import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { LiftResult } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import { useAuth, useUser } from '@clerk/expo';
import { meetConfig } from '@/data/meets/config';
import { resolvedMeetTimeZone } from '@/utils/timezone';
import { useSelectedMeet } from '@/contexts/SelectedMeetContext';
import { useSubscription } from '@/contexts/SubscriptionContext';
import { confirmedSubscriptionFor } from '@/lib/confirmed-entitlement';
import { storedScheduleOrEmpty } from '@/lib/database/meet-data-reads';
import { syncSavedWidget, clearSavedWidget } from '@/utils/savedWidget';
import { reindexAppEntities } from '@/utils/appIntents';
import type { Schedule as ScheduleType } from '@/types/schedule';
import {
  countPendingWrites,
  isFlushing,
  outboxFlushed,
  storedOutbox,
} from '@/lib/saved-sessions-outbox';
import { clearAccountDeleted, isAccountDeleted, onAccountDeleted } from '@/lib/deleted-accounts';
import { logged } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { createWriteChain } from '@/lib/data/write-chain';
import {
  clearSavedSessionsCache,
  createSavedSessionsCache,
  type SavedSession,
  type SavedSessionsStore,
  sessionsCommitted,
  storedSessions as storedSessionsFor,
} from '@/lib/saved-sessions-store';
import {
  createLoadChain,
  createRefreshThrottle,
  savedSessionsLoaded,
  savedSessionsLoadKey,
  storedSessionsSettled,
} from '@/lib/saved-sessions-load';
import { startedSessionsPruned } from '@/lib/saved-sessions-prune';
import {
  athletesSaved,
  type SavedSessionsActionDeps,
  type SaveSessionOptions,
  type SessionEditOptions,
  sessionRemoved,
  sessionSaved,
  sessionsReset,
} from '@/lib/saved-sessions-actions';
import { useIsUnder13 } from '@/hooks/useKnownAge';
import { useStorageUser } from '@/hooks/saved-sessions/useStorageUser';
import { useOwnerReset } from '@/hooks/saved-sessions/useOwnerReset';
import { useReconnectReplay } from '@/hooks/saved-sessions/useReconnectReplay';
import { useForegroundRefresh } from '@/hooks/saved-sessions/useForegroundRefresh';
import { useReminderSync } from '@/hooks/saved-sessions/useReminderSync';
import { useScheduleTimedSessions } from '@/hooks/saved-sessions/useScheduleTimedSessions';

export type { SavedSession } from '@/lib/saved-sessions-store';

export const SIGN_IN_GRACE_MS = 5_000;

const NO_SESSIONS: SavedSession[] = [];

function clearWidgetAndReindex(): void {
  clearSavedWidget();
  reindexAppEntities();
}

const widgetTimeZone = (meet: MeetName, lastKnown: Map<MeetName, string | null>) =>
  meetConfig(meet).pipe(
    Effect.map((config) => {
      const timeZone = resolvedMeetTimeZone(config);
      lastKnown.set(meet, timeZone);
      return timeZone;
    }),
    bugsAsFailures,
    Effect.catch((failure) =>
      logged('[Widget] Meet config unavailable; using the last known zone', 'warn')(failure).pipe(
        Effect.map(() => lastKnown.get(meet) ?? null),
      ),
    ),
  );

export function useSavedSessions() {
  const { user, isLoaded: isClerkLoaded } = useUser();
  const { getToken } = useAuth();
  const { selectedMeet, isLoading: isLoadingMeets, isResolvingStoredMeet } = useSelectedMeet();
  const { isSubscribed, confirmedEntitlement } = useSubscription();
  const clerkUserId = useIsUnder13() ? undefined : user?.id;
  const { storageUserId, hasResolvedUser, isSignedOut, canEdit, stillValid } = useStorageUser(clerkUserId, Boolean(isClerkLoaded));
  const activeUserId = clerkUserId ?? storageUserId;
  const activeUserIdRef = useRef(activeUserId);
  const [published, setPublished] = useState<{ owner: string | null; sessions: SavedSession[] } | null>(null);
  const storedSessions = published?.owner === activeUserId ? published.sessions : null;
  const resetOwner = useOwnerReset(activeUserId, isSignedOut);
  const changedOwner = resetOwner && activeUserId !== null;
  const savedSessions = useScheduleTimedSessions(storedSessions ?? NO_SESSIONS, selectedMeet);
  const isMeetSettled = selectedMeet !== null || !(isLoadingMeets || isResolvingStoredMeet);
  const canSyncWidget = storedSessions !== null && isMeetSettled;
  const [isLoading, setIsLoading] = useState(true);
  useEffect(() => {
    if (clerkUserId) clearAccountDeleted(clerkUserId);
  }, [clerkUserId]);
  const [authExpired, setAuthExpired] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [hasUnsentWrites, setHasUnsentWrites] = useState(false);
  const syncFailed = loadFailed || hasUnsentWrites;
  const syncFailedRef = useRef(syncFailed);
  syncFailedRef.current = syncFailed;
  const pendingWriteCountRef = useRef(0);
  const showsUnconfirmedEditRef = useRef(false);
  const isAwaitingSignInRef = useRef(!clerkUserId);
  const widgetZonesRef = useRef(new Map<MeetName, string | null>());
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const confirmedIsSubscribed = confirmedSubscriptionFor(confirmedEntitlement, clerkUserId);
  const confirmedIsSubscribedRef = useRef(confirmedIsSubscribed);
  confirmedIsSubscribedRef.current = confirmedIsSubscribed;
  const mutationQueue = useRef(createWriteChain()).current;
  const unconfirmedEdits = useRef<SavedSessionsActionDeps['unconfirmedEdits']>(new Map()).current;
  const isUserConfirmed = (canEdit && activeUserId !== null && storedSessions !== null) || isSignedOut;
  useEffect(() => {
    setLoadFailed(false);
    setAuthExpired(false);
    setHasUnsentWrites(false);
    pendingWriteCountRef.current = 0;
    showsUnconfirmedEditRef.current = false;
  }, [activeUserId]);
  useEffect(() => {
    if (changedOwner) clearWidgetAndReindex();
  }, [changedOwner]);
  activeUserIdRef.current = activeUserId;
  const clerkUserIdRef = useRef(clerkUserId);
  clerkUserIdRef.current = clerkUserId;
  const storeRef = useRef<SavedSessionsStore | null>(null);
  if (storeRef.current === null) {
    storeRef.current = {
      cache: createSavedSessionsCache(),
      isActive: (userId) => activeUserIdRef.current === userId && !isAccountDeleted(userId),
      publish: (sessions) => {
        showsUnconfirmedEditRef.current = false;
        setPublished({ owner: activeUserIdRef.current, sessions });
      },
    };
  }
  const store = storeRef.current;

  useEffect(
    () =>
      onAccountDeleted((userId) => {
        unconfirmedEdits.delete(userId);
        if (activeUserIdRef.current !== userId) return;
        store.publish([]);
        setIsLoading(false);
        setHasUnsentWrites(false);
        pendingWriteCountRef.current = 0;
        clearWidgetAndReindex();
        clearSavedSessionsCache(store.cache);
      }),
    [store, unconfirmedEdits],
  );

  useEffect(() => {
    if (!hasResolvedUser || activeUserId) return;
    store.publish([]);
    setIsLoading(false);
    setAuthExpired(false);
    setLoadFailed(false);
    setHasUnsentWrites(false);
    pendingWriteCountRef.current = 0;
    clearWidgetAndReindex();
    clearSavedSessionsCache(store.cache);
  }, [hasResolvedUser, activeUserId, store]);

  useEffect(() => {
    if (!canSyncWidget) return;
    if (!selectedMeet) {
      syncSavedWidget(null, savedSessions);
      reindexAppEntities();
      return;
    }
    const widgetSync = Effect.runFork(
      widgetTimeZone(selectedMeet, widgetZonesRef.current).pipe(
        Effect.map((timeZone) => {
          syncSavedWidget(selectedMeet, savedSessions, timeZone);
          reindexAppEntities();
        }),
        bugsAsFailures,
        Effect.catch(logged('Error syncing the saved-sessions widget:')),
      ),
    );
    return () => widgetSync.interruptUnsafe();
  }, [canSyncWidget, selectedMeet, savedSessions]);

  const commitSessions = useCallback(
    (nextSessions: SavedSession[]) => sessionsCommitted(store, activeUserId, nextSessions),
    [activeUserId, store],
  );

  const readStoredSessions = useCallback(
    (forceStorageRead = false) => storedSessionsFor(store, activeUserId, forceStorageRead),
    [activeUserId, store],
  );

  const refreshPendingCount = useCallback((syncExpected = false) => {
    if (!activeUserId) return Effect.void;
    return storedOutbox(activeUserId).pipe(
      Effect.map((outbox) => {
        if (activeUserIdRef.current !== activeUserId) return;
        const unsent = countPendingWrites(outbox);
        const reloadReportsRefusal = unsent === 0 && Boolean(clerkUserIdRef.current);
        pendingWriteCountRef.current = unsent + (outbox.refusedRev === undefined ? 0 : 1);
        if (pendingWriteCountRef.current === 0) setHasUnsentWrites(showsUnconfirmedEditRef.current);
        else if (!syncExpected && !reloadReportsRefusal && !isAwaitingSignInRef.current && !outbox.local && !isFlushing(activeUserId)) setHasUnsentWrites(true);
      }),
      bugsAsFailures,
      Effect.tapError(logged('Saved sessions: could not read the outbox')),
      Effect.catch(() => Effect.sync(() => {
        if (activeUserIdRef.current === activeUserId) setHasUnsentWrites(pendingWriteCountRef.current > 0 || showsUnconfirmedEditRef.current);
      })),
    );
  }, [activeUserId]);

  useEffect(() => {
    isAwaitingSignInRef.current = !clerkUserId;
    if (clerkUserId) return;
    const timer = setTimeout(() => {
      isAwaitingSignInRef.current = false;
      Effect.runFork(refreshPendingCount());
    }, SIGN_IN_GRACE_MS);
    return () => clearTimeout(timer);
  }, [clerkUserId, refreshPendingCount]);

  const syncOutbox = useCallback(() => Effect.gen(function* () {
    if (!clerkUserId || activeUserId !== clerkUserId) {
      yield* refreshPendingCount();
      return null;
    }
    const flushingUserId = clerkUserId;
    const getFlushToken = async () => {
      if (activeUserIdRef.current !== flushingUserId) return null;
      const token = (await getTokenRef.current()) ?? null;
      return activeUserIdRef.current === flushingUserId ? token : null;
    };
    const settled = yield* Effect.result(
      storedSessionsSettled({ getToken: getFlushToken, queue: mutationQueue, readStoredSessions, store }, flushingUserId).pipe(bugsAsFailures),
    );
    if (Result.isFailure(settled) || !settled.success) {
      yield* refreshPendingCount();
      yield* Effect.fromResult(settled);
      return null;
    }
    const result = yield* outboxFlushed(flushingUserId, getFlushToken);
    if (activeUserIdRef.current === clerkUserId) {
      pendingWriteCountRef.current = result.remaining;
      if (result.authExpired) setAuthExpired(true);
      else if (result.delivered > 0) setAuthExpired(false);
      yield* refreshPendingCount();
    }
    return result;
  }), [activeUserId, clerkUserId, mutationQueue, readStoredSessions, refreshPendingCount, store]);

  const reloadWithoutPruningRef = useRef(() => {});
  const editableUserId = canEdit ? activeUserId : null;
  const editor = useRef({ editableUserId, stillValid });
  editor.current = { editableUserId, stillValid };
  const actionDeps = useMemo<SavedSessionsActionDeps>(() => ({
    userId: editableUserId,
    queue: mutationQueue,
    isActive: (id) => editor.current.editableUserId === id && editor.current.stillValid() && store.isActive(id),
    publishPending: (sessions) => {
      store.publish(sessions);
      showsUnconfirmedEditRef.current = true;
      setHasUnsentWrites(true);
    },
    readStoredSessions,
    commitSessions,
    syncOutbox,
    reloadWithoutPruning: () => reloadWithoutPruningRef.current(),
    unconfirmedEdits,
  }), [editableUserId, commitSessions, mutationQueue, readStoredSessions, store, syncOutbox, unconfirmedEdits]);

  const edits = useMemo(() => ({
    sessionSaved: (session: SavedSession, options?: SaveSessionOptions) => sessionSaved(actionDeps, session, options),
    sessionRemoved: (sessionId: string, options?: SessionEditOptions) => sessionRemoved(actionDeps, sessionId, options),
    athletesSaved: (athletes: LiftResult[], meet: MeetName, scheduleOverride?: ScheduleType) =>
      athletesSaved(actionDeps, athletes, meet, scheduleOverride),
    sessionsReset: (meet?: MeetName) => sessionsReset(actionDeps, meet),
  }), [actionDeps]);

  const pruneStartedSessions = useMemo(() => startedSessionsPruned({
    clerkUserId,
    isSubscribed: () => confirmedIsSubscribedRef.current,
    isActive: store.isActive,
    getToken: () => getTokenRef.current(),
    readStoredSessions,
    removeSession: edits.sessionRemoved,
    readSchedule: storedScheduleOrEmpty,
  }), [clerkUserId, edits, readStoredSessions, store]);

  const listLoaded = useCallback((prunes = true) => savedSessionsLoaded({
    ...actionDeps,
    userId: activeUserId,
    isActive: store.isActive,
    verified: Boolean(clerkUserId),
    store,
    getToken: () => getTokenRef.current(),
    refreshPendingCount,
    pruneStartedSessions: prunes ? pruneStartedSessions : Effect.void,
    setIsLoading,
    setAuthExpired,
    setSyncFailed: setLoadFailed,
  }), [
    actionDeps,
    activeUserId,
    clerkUserId,
    pruneStartedSessions,
    refreshPendingCount,
    store,
  ]);

  const loadChain = useRef(createLoadChain()).current;
  const refreshThrottle = useRef(createRefreshThrottle()).current;
  const loadKey = savedSessionsLoadKey(activeUserId, Boolean(clerkUserId));
  const sessionsLoaded = useMemo(() => Effect.suspend(() => {
    refreshThrottle.markRun();
    return loadChain.run(loadKey, listLoaded());
  }), [listLoaded, loadChain, loadKey, refreshThrottle]);

  reloadWithoutPruningRef.current = () => Effect.runFork(loadChain.run(`${loadKey}:without-pruning`, listLoaded(false), { fresh: true }));

  const sessionsRefreshed = useMemo(() => Effect.suspend(() => {
    if (!activeUserId) return Effect.void;
    if (!syncFailedRef.current && !refreshThrottle.shouldRun()) return Effect.void;
    return sessionsLoaded;
  }), [activeUserId, refreshThrottle, sessionsLoaded]);
  useForegroundRefresh(Boolean(activeUserId), sessionsRefreshed);

  const lastLoadKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeUserId) {
      lastLoadKeyRef.current = null;
      return;
    }
    if (lastLoadKeyRef.current === loadKey) return;
    lastLoadKeyRef.current = loadKey;
    Effect.runFork(sessionsLoaded);
  }, [activeUserId, hasResolvedUser, loadKey, sessionsLoaded]);

  const lastConfirmedRef = useRef({ userId: clerkUserId, confirmed: confirmedIsSubscribed });
  useEffect(() => {
    const last = lastConfirmedRef.current;
    lastConfirmedRef.current = { userId: clerkUserId, confirmed: confirmedIsSubscribed };
    if (!clerkUserId || last.userId !== clerkUserId) return;
    if (confirmedIsSubscribed === true && last.confirmed !== true) {
      Effect.runFork(loadChain.run(loadKey, listLoaded(), { fresh: true }));
    }
  }, [clerkUserId, confirmedIsSubscribed, listLoaded, loadChain, loadKey]);

  const reconnected = useCallback((hasPendingWrites: boolean) => {
    if (loadChain.isRunning() && activeUserId) {
      refreshThrottle.markRun();
      return loadChain.run(loadKey, listLoaded(), { fresh: true });
    }
    return hasPendingWrites ? sessionsLoaded : sessionsRefreshed;
  }, [activeUserId, listLoaded, loadChain, loadKey, refreshThrottle, sessionsLoaded, sessionsRefreshed]);
  useReconnectReplay(clerkUserId, pendingWriteCountRef, reconnected);

  useReminderSync(
    savedSessions,
    isSubscribed,
    changedOwner || (hasResolvedUser && storedSessions !== null && !isLoading && isUserConfirmed),
  );

  const isSessionSaved = useCallback((sessionId: string) => {
    if (!activeUserId) return false;
    return savedSessions.some(session => session.id === sessionId);
  }, [activeUserId, savedSessions]);

  return useMemo(() => ({
    ...edits,
    userId: activeUserId,
    isUserConfirmed,
    savedSessions,
    isLoading,
    authExpired,
    syncFailed,
    sessionsLoaded,
    isSessionSaved,
  }), [
    edits,
    activeUserId,
    isUserConfirmed,
    savedSessions,
    isLoading,
    authExpired,
    syncFailed,
    sessionsLoaded,
    isSessionSaved,
  ]);
}
