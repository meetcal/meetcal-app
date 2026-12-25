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
  readOutbox,
} from '@/lib/saved-sessions-outbox';
import { clearAccountDeleted, onAccountDeleted } from '@/lib/deleted-accounts';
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
} from '@/lib/saved-sessions-load';
import { pruneStartedSessions as pruneStartedSessionsFor } from '@/lib/saved-sessions-prune';
import {
  migrateLegacySessions as migrateLegacySessionsFor,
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
  const [storedSessions, setSavedSessions] = useState<SavedSession[] | null>(null);
  const savedSessions = useScheduleTimedSessions(storedSessions ?? NO_SESSIONS, selectedMeet);
  const isMeetSettled = selectedMeet !== null || !(isLoadingMeets || isResolvingStoredMeet);
  const canSyncWidget = storedSessions !== null && isMeetSettled;
  const [isLoading, setIsLoading] = useState(true);
  const clerkUserId = user?.id;
  const { storageUserId, hasResolvedUser, isSignedOut } = useStorageUser(clerkUserId, Boolean(isClerkLoaded));
  useEffect(() => {
    if (clerkUserId) clearAccountDeleted(clerkUserId);
  }, [clerkUserId]);
  const [authExpired, setAuthExpired] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);
  const syncFailedRef = useRef(syncFailed);
  syncFailedRef.current = syncFailed;
  const pendingWriteCountRef = useRef(0);
  const widgetZonesRef = useRef(new Map<MeetName, string | null>());
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const confirmedIsSubscribed = confirmedSubscriptionFor(confirmedEntitlement, clerkUserId);
  const confirmedIsSubscribedRef = useRef(confirmedIsSubscribed);
  confirmedIsSubscribedRef.current = confirmedIsSubscribed;
  const mutationQueue = useRef(createSerialQueue()).current;
  const activeUserId = clerkUserId ?? storageUserId;
  const isUserConfirmed = activeUserId !== null || isSignedOut;
  useEffect(() => setSyncFailed(false), [activeUserId]);
  const activeUserIdRef = useRef(activeUserId);
  activeUserIdRef.current = activeUserId;
  const storeRef = useRef<SavedSessionsStore | null>(null);
  if (storeRef.current === null) {
    storeRef.current = {
      cache: createSavedSessionsCache(),
      isActive: (userId) => activeUserIdRef.current === userId,
      publish: setSavedSessions,
    };
  }
  const store = storeRef.current;

  useEffect(
    () =>
      onAccountDeleted((userId) => {
        if (activeUserIdRef.current !== userId) return;
        setSavedSessions([]);
        pendingWriteCountRef.current = 0;
        clearWidgetAndReindex();
        clearSavedSessionsCache(store.cache);
      }),
    [store],
  );

  useEffect(() => {
    if (!hasResolvedUser || activeUserId) return;
    setSavedSessions([]);
    setIsLoading(false);
    setAuthExpired(false);
    setSyncFailed(false);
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

  const refreshPendingCount = useCallback(async () => {
    if (!activeUserId) return;
    try {
      const count = countPendingWrites(await readOutbox(activeUserId));
      if (activeUserIdRef.current === activeUserId) pendingWriteCountRef.current = count;
    } catch (error) {
      console.error('Saved sessions: could not read the outbox', error);
    }
  }, [activeUserId]);

  const syncOutbox = useCallback(async (): Promise<FlushResult | null> => {
    if (!clerkUserId || activeUserId !== clerkUserId) {
      await refreshPendingCount();
      return null;
    }
    const flushingUserId = clerkUserId;
    const result = await flushOutbox(flushingUserId, async () => {
      if (activeUserIdRef.current !== flushingUserId) return null;
      const token = (await getTokenRef.current()) ?? null;
      return activeUserIdRef.current === flushingUserId ? token : null;
    });
    if (activeUserIdRef.current === clerkUserId) {
      pendingWriteCountRef.current = result.remaining;
      if (result.authExpired) setAuthExpired(true);
      else if (result.delivered > 0) setAuthExpired(false);
    }
    return result;
  }, [activeUserId, clerkUserId, refreshPendingCount]);

  const actionDeps = useMemo<SavedSessionsActionDeps>(() => ({
    userId: activeUserId,
    queue: mutationQueue,
    readStoredSessions: () => readStoredSessions(),
    commitSessions,
    syncOutbox,
  }), [activeUserId, commitSessions, mutationQueue, readStoredSessions, syncOutbox]);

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
    removeSession,
    readSchedule: getMeetSchedule,
  }), [clerkUserId, readStoredSessions, removeSession, store]);

  const runLoad = useCallback(() => loadSavedSessionsFor({
    userId: activeUserId,
    verified: Boolean(clerkUserId),
    store,
    queue: mutationQueue,
    getToken: () => getTokenRef.current(),
    readStoredSessions,
    commitSessions,
    refreshPendingCount,
    syncOutbox,
    pruneStartedSessions,
    setIsLoading,
    setAuthExpired,
    setSyncFailed,
  }), [
    activeUserId,
    clerkUserId,
    commitSessions,
    mutationQueue,
    pruneStartedSessions,
    readStoredSessions,
    refreshPendingCount,
    store,
    syncOutbox,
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
      if (hasResolvedUser) {
        setSavedSessions([]);
        setIsLoading(false);
      }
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
    hasResolvedUser && !isLoading && (activeUserId !== null || Boolean(isClerkLoaded)),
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

  const migrateLegacySessions = useCallback(
    (currentMeet: MeetName) => migrateLegacySessionsFor(actionDeps, currentMeet),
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
    migrateLegacySessions,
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
    migrateLegacySessions,
  ]);
}
