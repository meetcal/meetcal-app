import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MeetName, Meet } from '@/data/types/meet';
import { SyncManager } from '@/lib/database/sync-manager';
import { clearExpiredDownloadedMeets } from '@/lib/database/downloaded-meet-expiry';
import { isMeetExplicitlyDownloaded } from '@/lib/database/meet-downloads-registry';
import { primeScheduleCache, primeScheduleFetch } from '@/lib/database/schedule-resource';
import { prefetchCriticalMeetData, prefetchMeetData, warmMeetData } from '@/lib/database/meet-manager';
import { fetchMeetsFresh } from '@/lib/database/meets-fetch';
import { getCachedMeets } from '@/lib/database/meets-list-cache';
import { awaitServerClock, getTrustedNow } from '@/lib/api/server-clock';
import { fetchApiMeetByName } from '@/lib/api/meets-api';
import { startupTiming } from '@/lib/startup-timing';
import {
  decideAfterActiveMeetLookup,
  decideAfterFreshList,
  decideAfterStoredMeetLookup,
  decideFromCachedList,
  isMeetCompleted,
  refreshedMeetDetails,
  type LaunchDecision,
} from '@/lib/launch-meet';
import { subscribeToNetworkChanges } from '@/lib/networkUtils';
import {
  RECONNECT_REFETCH_JITTER_MAX_MS,
  reconnectRefetchDelayMs,
} from '@/lib/data/mutable-resource';
import { reindexAppEntities } from '@/utils/appIntents';
import { devLog } from '@/lib/logger';
import { parseStoredMeetNamed } from '@/lib/stored-meet';

type SelectedMeetContextType = {
  selectedMeet: MeetName | null;
  meetDetails: Meet | null;
  availableMeets: Meet[];
  setSelectedMeet: (meet: MeetName) => Promise<void>;
  isLoading: boolean;
  isResolvingStoredMeet: boolean;
  forceSync: () => Promise<void>;
  refreshAvailableMeets: () => Promise<void>;
};

const SELECTED_MEET_KEY = '@selected_meet';
const MEET_LIST_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
export { RECONNECT_REFETCH_JITTER_MAX_MS };
const SELECTED_MEET_DETAILS_KEY = '@selected_meet_details';

function launchNow(): Date {
  return getTrustedNow() ?? new Date();
}

async function lookUpMeetForLaunch(name: string): Promise<Meet | null> {
  const meet = await fetchApiMeetByName(name);
  if (meet && getTrustedNow() === null && isMeetCompleted(meet, launchNow())) await awaitServerClock();
  return meet;
}

const SelectedMeetContext = createContext<SelectedMeetContextType | undefined>(undefined);

export function SelectedMeetProvider({ children }: { children: React.ReactNode }) {
  const [selectedMeet, setSelectedMeetState] = useState<MeetName | null>(null);
  const [meetDetails, setMeetDetails] = useState<Meet | null>(null);
  const [availableMeets, setAvailableMeets] = useState<Meet[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isResolvingStoredMeet, setIsResolvingStoredMeet] = useState(false);
  const [syncManager, setSyncManager] = useState<SyncManager | null>(null);
  const lastNetworkStateRef = useRef<boolean | null>(null);
  const reconnectRefetchRef = useRef<{
    timer: ReturnType<typeof setTimeout> | null;
    inFlight: boolean;
  }>({ timer: null, inFlight: false });
  const loadRunRef = useRef(0);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  const meetDetailsRef = useRef<Meet | null>(null);
  useEffect(() => {
    meetDetailsRef.current = meetDetails;
  }, [meetDetails]);

  const beginMeetWarmup = useCallback(
    (meet: MeetName, label: string, rosterAfterFirstScreen = false) => {
      const options = rosterAfterFirstScreen
        ? { rosterAfter: startupTiming.whenFirstScreen() }
        : undefined;
      warmMeetData(meet, options).catch((error) => {
        console.error(`Error ${label}:`, error);
      });
    },
    [],
  );

  useEffect(() => {
    if (!selectedMeet) {
      setSyncManager(null);
      return;
    }
    const manager = new SyncManager(selectedMeet);
    manager.start();
    setSyncManager(manager);
    return () => {
      manager.stopSync();
    };
  }, [selectedMeet]);

  const activateMeet = useCallback((meet: MeetName, meetData: Meet) => {
    setSelectedMeetState(meet);
    setMeetDetails(meetData);
    void reindexAppEntities();
  }, []);

  const setSelectedMeet = useCallback(async (meet: MeetName) => {
    const previousMeet = selectedMeet;
    const previousMeetDetails = meetDetails;

    const supersedeInFlightLoad = (next: MeetName | null) => {
      if (next !== previousMeet) loadRunRef.current += 1;
    };

    let meetData = availableMeets.find(m => m.name === meet);
    let resolvedOutOfWindow = false;
    if (!meetData) {
      let fetched: Meet | null;
      try {
        fetched = await fetchApiMeetByName(meet);
      } catch (error) {
        console.error('Error looking up selected meet:', error);
        throw error;
      }
      if (fetched) {
        meetData = fetched;
        resolvedOutOfWindow = true;
      }
    }

    if (!meetData) {
      console.error('Selected meet not found in available meets');
      supersedeInFlightLoad(null);
      setSelectedMeetState(null);
      setMeetDetails(null);
      await AsyncStorage.removeMany([SELECTED_MEET_KEY, SELECTED_MEET_DETAILS_KEY]);
      throw new Error('Selected meet not found in available meets');
    }

    try {
      supersedeInFlightLoad(meet);
      activateMeet(meet, meetData);

      await AsyncStorage.setItem(SELECTED_MEET_KEY, meet);
      if (resolvedOutOfWindow) {
        await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, JSON.stringify(meetData));
      } else {
        await AsyncStorage.removeItem(SELECTED_MEET_DETAILS_KEY);
      }

      beginMeetWarmup(meet, 'preloading meet data');
    } catch (error) {
      console.error('Error saving selected meet:', error);
      if (previousMeet && previousMeetDetails) {
        activateMeet(previousMeet, previousMeetDetails);
      } else {
        setSelectedMeetState(null);
        setMeetDetails(null);
      }
      throw error;
    }
  }, [selectedMeet, meetDetails, availableMeets, activateMeet, beginMeetWarmup]);

  const initializeMeetData = useCallback(async (meet: MeetName, meetData: Meet) => {
    activateMeet(meet, meetData);
    beginMeetWarmup(meet, 'initializing meet data', true);
  }, [activateMeet, beginMeetWarmup]);

  const applyLaunchDecision = useCallback(
    async (decision: LaunchDecision, isStale: () => boolean): Promise<boolean> => {
      if (decision.clearStored) {
        await AsyncStorage.removeMany([SELECTED_MEET_KEY, SELECTED_MEET_DETAILS_KEY]);
        if (isStale()) return false;
      }
      if (decision.select) {
        await initializeMeetData(decision.select.name, decision.select);
        if (isStale()) return false;
      }
      if (decision.persistDetails) {
        await AsyncStorage.setItem(SELECTED_MEET_DETAILS_KEY, JSON.stringify(decision.persistDetails));
        if (isStale()) return false;
      }
      return true;
    },
    [initializeMeetData],
  );

  const loadMeets = useCallback(async () => {
    const runId = ++loadRunRef.current;
    const isStale = () => !isMountedRef.current || loadRunRef.current !== runId;
    let swept = false;
    const sweepExpiredOnce = () => {
      if (swept) return;
      swept = true;
      void awaitServerClock()
        .then(() => clearExpiredDownloadedMeets())
        .catch((error) => {
          console.error('Error clearing expired downloaded meets:', error);
        });
    };
    const isLaunchRun = runId === 1 && !selectedMeet;

    try {
      const [cachedMeets, stored, storedDetailsRaw] = await Promise.all([
        getCachedMeets(),
        AsyncStorage.getItem(SELECTED_MEET_KEY).then((name) => {
          if (isLaunchRun && name) {
            primeScheduleCache(name);
            primeScheduleFetch(name);
          }
          return name;
        }),
        AsyncStorage.getItem(SELECTED_MEET_DETAILS_KEY),
      ]);
      if (isStale()) return;

      const fromCache = decideFromCachedList({ cachedMeets, stored, selectedMeet, now: launchNow() });
      let activeMeet = fromCache.activeMeet;
      let choseFromCache = fromCache.select !== null;
      let keepsStoredMeet = false;
      if (isLaunchRun) {
        startupTiming.setFlags({
          meetsCacheHit: fromCache.paintCachedList,
          neededMeetLookup: fromCache.lookUpStoredMeet,
        });
      }
      if (fromCache.paintCachedList) {
        setAvailableMeets(cachedMeets);
        if (!(await applyLaunchDecision(fromCache, isStale))) return;
        if (fromCache.resolving) setIsResolvingStoredMeet(true);
        setIsLoading(false);
        if (isLaunchRun && !fromCache.lookUpStoredMeet) startupTiming.mark('meetsPaintedFromCache');
      }

      if (fromCache.lookUpStoredMeet && stored) {
        let found: Meet | null = null;
        let lookupFailed = false;
        try {
          found = await lookUpMeetForLaunch(stored);
        } catch {
          lookupFailed = true;
          found = parseStoredMeetNamed(storedDetailsRaw, stored);
        }
        if (isStale()) return;
        const afterLookup = decideAfterStoredMeetLookup({
          stored,
          found,
          lookupFailed,
          cachedMeets,
          now: launchNow(),
        });
        if (!(await applyLaunchDecision(afterLookup, isStale))) return;
        keepsStoredMeet = afterLookup.keepsStoredMeet;
        if (afterLookup.select) activeMeet = afterLookup.select.name;
        choseFromCache = !keepsStoredMeet && afterLookup.select !== null;
        setIsResolvingStoredMeet(false);
      }

      let freshMeets: Meet[];
      try {
        freshMeets = await fetchMeetsFresh();
      } finally {
        sweepExpiredOnce();
      }
      if (isStale()) return;
      setAvailableMeets((current) => {
        const currentSerialized = JSON.stringify(current);
        const nextSerialized = JSON.stringify(freshMeets);
        return currentSerialized === nextSerialized ? current : freshMeets;
      });

      const afterFreshList = decideAfterFreshList({
        freshMeets,
        activeMeet,
        selectedMeet,
        shownMeetName: meetDetailsRef.current?.name ?? null,
        keepsStoredMeet,
        choseFromCache,
        stored,
        storedDetailsRaw,
        now: launchNow(),
      });
      if (afterFreshList.kind === 'noMeets') {
        devLog('No meets available');
        setIsLoading(false);
        return;
      }
      if (afterFreshList.kind === 'keepSelection') return;
      if (afterFreshList.kind === 'lookUpActiveMeet') {
        let found: Meet | null;
        try {
          found = await lookUpMeetForLaunch(afterFreshList.meet);
        } catch {
          return;
        }
        if (isStale()) return;
        const afterLookup = decideAfterActiveMeetLookup({
          found,
          selectedMeet,
          freshMeets,
          now: launchNow(),
        });
        if (afterLookup.clearStored) {
          devLog('Selected meet no longer available, switching to first available meet');
        }
        await applyLaunchDecision(afterLookup, isStale);
        return;
      }
      if (afterFreshList.refreshShownDetails) {
        setMeetDetails((current) => refreshedMeetDetails(current, freshMeets) ?? current);
      }
      await applyLaunchDecision(afterFreshList, isStale);
    } catch (error) {
      sweepExpiredOnce();
      console.error('Error loading available meets:', error);
    } finally {
      if (!isStale()) {
        setIsLoading(false);
        setIsResolvingStoredMeet(false);
      }
    }
  }, [applyLaunchDecision, selectedMeet]);

  useEffect(() => {
    void loadMeets();

    const refreshInterval = setInterval(
      () => void loadMeets(),
      MEET_LIST_REFRESH_INTERVAL_MS,
    );

    return () => clearInterval(refreshInterval);
  }, [loadMeets]);

  useEffect(() => {
    const pending = reconnectRefetchRef.current;
    const unsubscribe = subscribeToNetworkChanges((isConnected) => {
      const wasConnected = lastNetworkStateRef.current;
      lastNetworkStateRef.current = isConnected;
      if (!isConnected || wasConnected !== false) return;

      if (pending.timer !== null || pending.inFlight) return;

      pending.timer = setTimeout(() => {
        pending.timer = null;
        pending.inFlight = true;
        void loadMeets().finally(() => {
          pending.inFlight = false;
        });
      }, reconnectRefetchDelayMs());
    });
    return () => {
      unsubscribe();
      if (pending.timer !== null) {
        clearTimeout(pending.timer);
        pending.timer = null;
      }
    };
  }, [loadMeets]);

  const forceSync = useCallback(async () => {
    if (!syncManager || !selectedMeet) return;

    try {
      if (await isMeetExplicitlyDownloaded(selectedMeet)) {
        await prefetchMeetData(selectedMeet);
      } else {
        await prefetchCriticalMeetData(selectedMeet);
      }
    } catch (error) {
      console.error('Error forcing sync:', error);
      throw error;
    }
  }, [syncManager, selectedMeet]);

  const refreshAvailableMeets = useCallback(async () => {
    try {
      let fresh: Meet[];
      try {
        fresh = await fetchMeetsFresh();
      } finally {
        await awaitServerClock()
          .then(() => clearExpiredDownloadedMeets())
          .catch((error) => {
            console.error('Error clearing expired downloaded meets:', error);
          });
      }
      setAvailableMeets((current) =>
        JSON.stringify(current) === JSON.stringify(fresh) ? current : fresh,
      );
    } catch (error) {
      console.error('Error refreshing available meets:', error);
      throw error;
    }
  }, []);

  const value = useMemo<SelectedMeetContextType>(
    () => ({
      selectedMeet,
      meetDetails,
      availableMeets,
      setSelectedMeet,
      isLoading,
      isResolvingStoredMeet,
      forceSync,
      refreshAvailableMeets,
    }),
    [
      selectedMeet,
      meetDetails,
      availableMeets,
      setSelectedMeet,
      isLoading,
      isResolvingStoredMeet,
      forceSync,
      refreshAvailableMeets,
    ],
  );

  return (
    <SelectedMeetContext.Provider value={value}>
      {children}
    </SelectedMeetContext.Provider>
  );
}

export function useSelectedMeet() {
  const context = useContext(SelectedMeetContext);
  if (context === undefined) {
    throw new Error('useSelectedMeet must be used within a SelectedMeetProvider');
  }
  return context;
} 
