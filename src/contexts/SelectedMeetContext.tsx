import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createRequiredContext } from '@/contexts/createRequiredContext';
import { MeetName, Meet } from '@/data/types/meet';
import { launchNow, useLaunchMeet } from '@/hooks/useLaunchMeet';
import { useMutableResource } from '@/hooks/useMutableResource';
import { SyncManager } from '@/lib/database/sync-manager';
import { clearExpiredDownloadedMeets } from '@/lib/database/downloaded-meet-expiry';
import { isMeetExplicitlyDownloaded } from '@/lib/database/meet-downloads-registry';
import { captureClearEpoch, isClearRunning, wasClearedSince } from '@/lib/database/offline-clears';
import { prefetchCriticalMeetData, prefetchMeetData, warmMeetData } from '@/lib/database/meet-manager';
import { meetsListResource } from '@/lib/database/meets-list-resource';
import { fetchApiMeetByName } from '@/lib/api/meets-api';
import { promised } from '@/lib/effects';
import { chooseLaunchMeet } from '@/lib/launch-meet';
import { forgetStoredMeet, storeListedMeet, storeUnlistedMeet } from '@/lib/selected-meet-store';
import { startupTiming } from '@/lib/startup-timing';
import { reindexAppEntities } from '@/utils/appIntents';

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

const MEET_LIST_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const NO_PARAMS: [] = [];
const NO_MEETS: Meet[] = [];

function warmMeet(meet: MeetName, options?: { rosterAfter: Promise<void> }): void {
  warmMeetData(meet, options).catch((error) => {
    console.error('Error preloading meet data:', error);
  });
}

async function refreshAvailableMeets(): Promise<void> {
  try {
    await promised(meetsListResource.revalidate());
  } finally {
    await clearExpiredDownloadedMeets();
  }
}

const [SelectedMeetContextProvider, useSelectedMeet] = createRequiredContext<SelectedMeetContextType>('SelectedMeet');

export { useSelectedMeet };

export function SelectedMeetProvider({ children }: { children: React.ReactNode }) {
  const [meetDetails, setMeetDetails] = useState<Meet | null>(null);
  const selectedMeet = meetDetails?.name ?? null;
  const shownMeet = useRef<Meet | null>(null);
  const list = useMutableResource({ resource: meetsListResource, params: NO_PARAMS, initialData: NO_MEETS });
  const { data: availableMeets, refresh: refreshList } = list;

  const showDetails = useCallback((meet: Meet | null) => {
    shownMeet.current = meet;
    setMeetDetails(meet);
  }, []);

  const activateMeet = useCallback((meet: Meet) => {
    showDetails(meet);
    void reindexAppEntities();
  }, [showDetails]);

  const openLaunchMeet = useCallback((meet: Meet) => {
    activateMeet(meet);
    warmMeet(meet.name, { rosterAfter: startupTiming.whenFirstScreen() });
  }, [activateMeet]);

  const { isLoading, isResolvingStoredMeet } = useLaunchMeet({
    list,
    shownMeet,
    openMeet: openLaunchMeet,
    updateShownDetails: showDetails,
  });

  useEffect(() => {
    const refreshInterval = setInterval(() => void refreshList(), MEET_LIST_REFRESH_INTERVAL_MS);
    return () => clearInterval(refreshInterval);
  }, [refreshList]);

  const listSettled = !list.isInitialLoading && !list.isRefreshing;
  useEffect(() => {
    if (listSettled) void clearExpiredDownloadedMeets();
  }, [listSettled]);

  useEffect(() => {
    if (!selectedMeet) return;
    const manager = new SyncManager(selectedMeet);
    manager.start();
    return () => {
      manager.stopSync();
    };
  }, [selectedMeet]);

  const setSelectedMeet = useCallback(async (meet: MeetName) => {
    const openAnotherMeet = () => {
      const next = chooseLaunchMeet(availableMeets, null, launchNow());
      if (next) openLaunchMeet(next);
      else showDetails(null);
    };

    const listed = availableMeets.find((candidate) => candidate.name === meet);
    const storeChoice = (details: Meet) => (listed ? storeListedMeet(meet) : storeUnlistedMeet(meet, details));
    if (shownMeet.current?.name === meet) {
      await storeChoice(shownMeet.current);
      return;
    }

    let details = listed ?? null;
    if (!details) {
      try {
        details = await fetchApiMeetByName(meet);
      } catch (error) {
        console.error('Error looking up selected meet:', error);
        throw error;
      }
    }

    if (!details) {
      console.error('Selected meet not found in available meets');
      openAnotherMeet();
      await forgetStoredMeet();
      throw new Error('Selected meet not found in available meets');
    }

    const previousDetails = shownMeet.current;
    try {
      activateMeet(details);
      await storeChoice(details);
      warmMeet(meet);
    } catch (error) {
      console.error('Error saving selected meet:', error);
      if (previousDetails) activateMeet(previousDetails);
      else openAnotherMeet();
      throw error;
    }
  }, [availableMeets, activateMeet, openLaunchMeet, showDetails]);

  const forceSync = useCallback(async () => {
    if (!selectedMeet) return;

    try {
      const epoch = captureClearEpoch();
      const downloaded = await isMeetExplicitlyDownloaded(selectedMeet);
      if (isClearRunning(selectedMeet) || wasClearedSince(selectedMeet, epoch)) return;
      if (downloaded) {
        await prefetchMeetData(selectedMeet);
      } else {
        await prefetchCriticalMeetData(selectedMeet);
      }
    } catch (error) {
      console.error('Error forcing sync:', error);
      throw error;
    }
  }, [selectedMeet]);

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
    ],
  );

  return (
    <SelectedMeetContextProvider value={value}>
      {children}
    </SelectedMeetContextProvider>
  );
}
