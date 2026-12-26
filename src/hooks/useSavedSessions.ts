import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { LiftResult } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import { useAuth, useUser } from '@clerk/expo';
import { getMeetConfig } from '@/data/meets/config';
import { resolvedMeetTimeZone } from '@/utils/timezone';
import { useSelectedMeet } from '@/contexts/SelectedMeetContext';
import { useSubscription } from '@/contexts/SubscriptionContext';
import { confirmedSubscriptionFor } from '@/lib/confirmed-entitlement';
import { getMeetSchedule } from '@/lib/database/meet-data-reads';
import { syncSavedWidget, clearSavedWidget } from '@/utils/savedWidget';
import { reindexAppEntities } from '@/utils/appIntents';
import type { Schedule as ScheduleType } from '@/types/schedule';
import {
  countPendingWrites,
  flushOutbox,
  type FlushResult,
  isFlushing,
  readOutbox,
} from '@/lib/saved-sessions-outbox';
import { clearAccountDeleted, isAccountDeleted, onAccountDeleted } from '@/lib/deleted-accounts';
import { createSerialQueue } from '@/lib/saved-sessions-queue';
import {
  clearSavedSessionsCache,
  commitStoredSessions,
  createSavedSessionsCache,
  readStoredSessions as readStoredSessionsFor,
  type SavedSession,
  type SavedSessionsStore,
} from '@/lib/saved-sessions-store';
import {
  createLoadChain,
  createRefreshThrottle,
  loadSavedSessionsFor,
  savedSessionsLoadKey,
  settlePreOutboxSessions,
} from '@/lib/saved-sessions-load';
import { pruneStartedSessions as pruneStartedSessionsFor } from '@/lib/saved-sessions-prune';
import {
  removeSession as removeSessionFor,
  resetAllSessions as resetAllSessionsFor,
  saveAllFromAthletes as saveAllFromAthletesFor,
  saveSession as saveSessionFor,
  type SaveSessionOptions,
  type SaveSessionsResult,
  type SessionEditOptions,
  type SavedSessionsActionDeps,
} from '@/lib/saved-sessions-actions';
import { useStorageUser } from '@/hooks/saved-sessions/useStorageUser';
import { useReconnectReplay } from '@/hooks/saved-sessions/useReconnectReplay';
import { useForegroundRefresh } from '@/hooks/saved-sessions/useForegroundRefresh';
import { useReminderSync } from '@/hooks/saved-sessions/useReminderSync';
import { useScheduleTimedSessions } from '@/hooks/saved-sessions/useScheduleTimedSessions';

export type { SavedSession } from '@/lib/saved-sessions-store';

export const SIGN_IN_GRACE_MS = 5_000;

const NO_SESSIONS: SavedSession[] = [];

function clearWidgetAndReindex(): void {
  clearSavedWidget();
  void reindexAppEntities();
}

export function useSavedSessions() {
  const { user, isLoaded: isClerkLoaded } = useUser();
  const { getToken } = useAuth();
  const { selectedMeet, isLoading: isLoadingMeets, isResolvingStoredMeet } = useSelectedMeet();
  const { isSubscribed, confirmedEntitlement } = useSubscription();
  const clerkUserId = user?.id;
  const { storageUserId, hasResolvedUser, isSignedOut } = useStorageUser(clerkUserId, Boolean(isClerkLoaded));
  const activeUserId = clerkUserId ?? storageUserId;
  const [published, setPublished] = useState<{ owner: string | null; sessions: SavedSession[] } | null>(null);
  const storedSessions = published?.owner === activeUserId ? published.sessions : null;
  const previousOwner = published?.owner ?? storageUserId;
  const changedOwner = Boolean(clerkUserId && previousOwner && previousOwner !== clerkUserId);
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
  const mutationQueue = useRef(createSerialQueue()).current;
  const unconfirmedEdits = useRef<SavedSessionsActionDeps['unconfirmedEdits']>(new Map()).current;
  const isUserConfirmed = (activeUserId !== null && storedSessions !== null) || isSignedOut;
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
  const activeUserIdRef = useRef(activeUserId);
  activeUserIdRef.current = activeUserId;
  const clerkUserIdRef = useRef(clerkUserId);
  clerkUserIdRef.current = clerkUserId;
  const storeRef = useRef<SavedSessionsStore | null>(null);
  if (storeRef.current === null) {
    storeRef.current = {
      cache: createSavedSessionsCache(),
      isActive: (userId) => activeUserIdRef.current === userId && !isAccountDeleted(userId),
      publish: (sessions) => {
        if (showsUnconfirmedEditRef.current && pendingWriteCountRef.current === 0) setHasUnsentWrites(false);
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
      void reindexAppEntities();
      return;
    }
    let cancelled = false;
    const syncWidget = (timeZone: string | null) => {
      if (cancelled) return;
      syncSavedWidget(selectedMeet, savedSessions, timeZone);
      void reindexAppEntities();
    };
    getMeetConfig(selectedMeet)
      .then(
        config => {
          const timeZone = resolvedMeetTimeZone(config);
          widgetZonesRef.current.set(selectedMeet, timeZone);
          syncWidget(timeZone);
        },
        (error: unknown) => {
          console.warn('[Widget] Meet config unavailable; using the last known zone', error);
          syncWidget(widgetZonesRef.current.get(selectedMeet) ?? null);
        },
      )
      .catch((error: unknown) => {
        console.error('Error syncing the saved-sessions widget:', error);
      });
    return () => {
      cancelled = true;
    };
  }, [canSyncWidget, selectedMeet, savedSessions]);

  const commitSessions = useCallback(
    (nextSessions: SavedSession[]) => commitStoredSessions(store, activeUserId, nextSessions),
    [activeUserId, store],
  );

  const readStoredSessions = useCallback(
    (forceStorageRead = false) => readStoredSessionsFor(store, activeUserId, forceStorageRead),
    [activeUserId, store],
  );

  const refreshPendingCount = useCallback(async (syncExpected = false) => {
    if (!activeUserId) return;
    try {
      const outbox = await readOutbox(activeUserId);
      if (activeUserIdRef.current !== activeUserId) return;
      const unsent = countPendingWrites(outbox);
      const reloadReportsRefusal = unsent === 0 && Boolean(clerkUserIdRef.current);
      pendingWriteCountRef.current = unsent + (outbox.refusedRev === undefined ? 0 : 1);
      if (pendingWriteCountRef.current === 0) setHasUnsentWrites(showsUnconfirmedEditRef.current);
      else if (!syncExpected && !reloadReportsRefusal && !isAwaitingSignInRef.current && !outbox.local && !isFlushing(activeUserId)) setHasUnsentWrites(true);
    } catch (error) {
      console.error('Saved sessions: could not read the outbox', error);
      if (activeUserIdRef.current === activeUserId) setHasUnsentWrites(pendingWriteCountRef.current > 0 || showsUnconfirmedEditRef.current);
    }
  }, [activeUserId]);

  useEffect(() => {
    isAwaitingSignInRef.current = !clerkUserId;
    if (clerkUserId) return;
    const timer = setTimeout(() => {
      isAwaitingSignInRef.current = false;
      void refreshPendingCount();
    }, SIGN_IN_GRACE_MS);
    return () => clearTimeout(timer);
  }, [clerkUserId, refreshPendingCount]);

  const syncOutbox = useCallback(async (): Promise<FlushResult | null> => {
    if (!clerkUserId || activeUserId !== clerkUserId) {
      await refreshPendingCount();
      return null;
    }
    const flushingUserId = clerkUserId;
    const getFlushToken = async () => {
      if (activeUserIdRef.current !== flushingUserId) return null;
      const token = (await getTokenRef.current()) ?? null;
      return activeUserIdRef.current === flushingUserId ? token : null;
    };
    let maySend = false;
    try {
      maySend = await settlePreOutboxSessions({ getToken: getFlushToken, queue: mutationQueue, readStoredSessions, store }, flushingUserId);
    } finally {
      if (!maySend) await refreshPendingCount();
    }
    if (!maySend) return null;
    const result = await flushOutbox(flushingUserId, getFlushToken);
    if (activeUserIdRef.current === clerkUserId) {
      pendingWriteCountRef.current = result.remaining;
      if (result.authExpired) setAuthExpired(true);
      else if (result.delivered > 0) setAuthExpired(false);
      await refreshPendingCount();
    }
    return result;
  }, [activeUserId, clerkUserId, mutationQueue, readStoredSessions, refreshPendingCount, store]);

  const reloadWithoutPruningRef = useRef(() => {});
  const actionDeps = useMemo<SavedSessionsActionDeps>(() => ({
    userId: activeUserId,
    queue: mutationQueue,
    isActive: store.isActive,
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
  }), [activeUserId, commitSessions, mutationQueue, readStoredSessions, store, syncOutbox, unconfirmedEdits]);

  const removeSession = useCallback(
    (sessionId: string, options?: SessionEditOptions) => removeSessionFor(actionDeps, sessionId, options),
    [actionDeps],
  );

  const pruneStartedSessions = useCallback(() => pruneStartedSessionsFor({
    clerkUserId,
    isSubscribed: () => confirmedIsSubscribedRef.current,
    isActive: store.isActive,
    getToken: () => getTokenRef.current(),
    readStoredSessions: () => readStoredSessions(),
    removeSession: (sessionId) => removeSessionFor(actionDeps, sessionId),
    readSchedule: getMeetSchedule,
  }), [actionDeps, clerkUserId, readStoredSessions, store]);

  const runLoad = useCallback((prunes = true) => loadSavedSessionsFor({
    ...actionDeps,
    verified: Boolean(clerkUserId),
    store,
    getToken: () => getTokenRef.current(),
    refreshPendingCount,
    pruneStartedSessions: prunes ? pruneStartedSessions : async () => undefined,
    setIsLoading,
    setAuthExpired,
    setSyncFailed: setLoadFailed,
  }), [
    actionDeps,
    clerkUserId,
    pruneStartedSessions,
    refreshPendingCount,
    store,
  ]);

  const loadChain = useRef(createLoadChain()).current;
  const refreshThrottle = useRef(createRefreshThrottle()).current;
  const loadsInFlightRef = useRef(0);
  const trackLoad = useCallback((load: Promise<void>): Promise<void> => {
    loadsInFlightRef.current += 1;
    const settle = () => {
      loadsInFlightRef.current -= 1;
    };
    load.then(settle, settle);
    return load;
  }, []);
  const loadSavedSessions = useCallback((): Promise<void> => {
    refreshThrottle.markRun();
    return trackLoad(
      loadChain.run(savedSessionsLoadKey(activeUserId, Boolean(clerkUserId)), runLoad),
    );
  }, [activeUserId, clerkUserId, loadChain, refreshThrottle, runLoad, trackLoad]);

  reloadWithoutPruningRef.current = () => {
    const key = `${savedSessionsLoadKey(activeUserId, Boolean(clerkUserId))}:without-pruning`;
    void trackLoad(loadChain.run(key, () => runLoad(false), { fresh: true }));
  };

  const refreshSavedSessions = useCallback(async (): Promise<void> => {
    if (!activeUserId) return;
    if (!syncFailedRef.current && !refreshThrottle.shouldRun()) return;
    await loadSavedSessions();
  }, [activeUserId, loadSavedSessions, refreshThrottle]);
  useForegroundRefresh(Boolean(activeUserId), refreshSavedSessions);

  const lastLoadKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeUserId) {
      lastLoadKeyRef.current = null;
      return;
    }
    const loadKey = savedSessionsLoadKey(activeUserId, Boolean(clerkUserId));
    if (lastLoadKeyRef.current === loadKey) return;
    lastLoadKeyRef.current = loadKey;
    void loadSavedSessions();
  }, [activeUserId, clerkUserId, hasResolvedUser, loadSavedSessions]);

  const lastConfirmedRef = useRef({ userId: clerkUserId, confirmed: confirmedIsSubscribed });
  useEffect(() => {
    const last = lastConfirmedRef.current;
    lastConfirmedRef.current = { userId: clerkUserId, confirmed: confirmedIsSubscribed };
    if (!clerkUserId || last.userId !== clerkUserId) return;
    if (confirmedIsSubscribed === true && last.confirmed !== true) {
      void trackLoad(loadChain.run(savedSessionsLoadKey(activeUserId, true), runLoad, { fresh: true }));
    }
  }, [activeUserId, clerkUserId, confirmedIsSubscribed, loadChain, runLoad, trackLoad]);

  const reconnect = useCallback(
    (hasPendingWrites: boolean): Promise<void> => {
      if (loadsInFlightRef.current > 0 && activeUserId) {
        refreshThrottle.markRun();
        return trackLoad(
          loadChain.run(savedSessionsLoadKey(activeUserId, Boolean(clerkUserId)), runLoad, {
            fresh: true,
          }),
        );
      }
      if (hasPendingWrites) return loadSavedSessions();
      return refreshSavedSessions();
    },
    [activeUserId, clerkUserId, loadChain, loadSavedSessions, refreshSavedSessions, refreshThrottle, runLoad, trackLoad],
  );
  useReconnectReplay(clerkUserId, pendingWriteCountRef, reconnect);

  useReminderSync(
    savedSessions,
    isSubscribed,
    changedOwner || (hasResolvedUser && storedSessions !== null && !isLoading && (activeUserId !== null || Boolean(isClerkLoaded))),
  );

  const saveSession = useCallback(
    (session: SavedSession, options?: SaveSessionOptions) =>
      saveSessionFor(actionDeps, session, options),
    [actionDeps],
  );

  const saveAllFromAthletes = useCallback(
    (
      athletes: LiftResult[],
      meet: MeetName,
      scheduleOverride?: ScheduleType,
    ): Promise<SaveSessionsResult> =>
      saveAllFromAthletesFor(actionDeps, athletes, meet, scheduleOverride),
    [actionDeps],
  );

  const isSessionSaved = useCallback((sessionId: string) => {
    if (!activeUserId) return false;
    return savedSessions.some(session => session.id === sessionId);
  }, [activeUserId, savedSessions]);

  const resetAllSessions = useCallback(
    (meet?: MeetName) => resetAllSessionsFor(actionDeps, meet),
    [actionDeps],
  );

  return useMemo(() => ({
    userId: activeUserId,
    isUserConfirmed,
    savedSessions,
    isLoading,
    authExpired,
    syncFailed,
    loadSavedSessions,
    saveAllFromAthletes,
    saveSession,
    removeSession,
    isSessionSaved,
    resetAllSessions,
  }), [
    activeUserId,
    isUserConfirmed,
    savedSessions,
    isLoading,
    authExpired,
    syncFailed,
    loadSavedSessions,
    saveAllFromAthletes,
    saveSession,
    removeSession,
    isSessionSaved,
    resetAllSessions,
  ]);
}
