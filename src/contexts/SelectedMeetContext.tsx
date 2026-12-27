import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createRequiredContext } from '@/contexts/createRequiredContext';
import { MeetName, Meet } from '@/data/types/meet';
import { launchNow, useLaunchMeet } from '@/hooks/useLaunchMeet';
import { useMutableResource } from '@/hooks/useMutableResource';
import { SyncManager } from '@/lib/database/sync-manager';
import { expiredDownloadsCleared } from '@/lib/database/downloaded-meet-expiry';
import type { CurrentMeets } from '@/lib/database/meets-list-cache';
import { explicitlyDownloaded } from '@/lib/database/meet-downloads-registry';
import { captureClearEpoch, isClearRunning, wasClearedSince } from '@/lib/database/offline-clears';
import { fullMeetPrefetched, meetWarmed, quickMeetPrefetched, type WarmMeetOptions } from '@/lib/database/meet-manager';
import { meetsListResource } from '@/lib/database/meets-list-resource';
import { meetByName } from '@/lib/api/meets-api';
import { logged } from '@/lib/device-storage';
import { bugsAsFailures, promised } from '@/lib/effects';
import { chooseLaunchMeet } from '@/lib/launch-meet';
import { meetsListState, type MeetsListState } from '@/lib/meets-list-state';
import { listedMeetStored, storedMeetForgotten, unlistedMeetStored } from '@/lib/selected-meet-store';
import { startupTiming } from '@/lib/startup-timing';
import { reindexAppEntities } from '@/utils/appIntents';

type SelectedMeetContextType = {
  selectedMeet: MeetName | null;
  meetDetails: Meet | null;
  availableMeets: Meet[];
  currentMeets: CurrentMeets;
  meetsState: MeetsListState;
  setSelectedMeet: (meet: MeetName) => Promise<void>;
  isLoading: boolean;
  isResolvingStoredMeet: boolean;
  forceSync: () => Promise<void>;
  refreshAvailableMeets: () => Promise<void>;
};

const MEET_LIST_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const NO_PARAMS: [] = [];
const NO_MEETS: Meet[] = [];

function warmMeet(meet: MeetName, options?: WarmMeetOptions): void {
  Effect.runFork(meetWarmed(meet, options).pipe(bugsAsFailures, Effect.catch(logged('Error preloading meet data:'))));
}

const selectionSynced = Effect.fnUntraced(function* (meet: MeetName | null) {
  if (!meet) return;
  const epoch = captureClearEpoch();
  const downloaded = yield* explicitlyDownloaded(meet);
  if (isClearRunning(meet) || wasClearedSince(meet, epoch)) return;
  if (downloaded) yield* fullMeetPrefetched(meet);
  else yield* quickMeetPrefetched(meet);
}, bugsAsFailures, Effect.tapError(logged('Error forcing sync:')));

class MeetsListNotRefreshed extends Data.TaggedError('MeetsListNotRefreshed')<{ message: string }> {}

class SelectedMeetNotFound extends Data.TaggedError('SelectedMeetNotFound')<{ message: string }> {}

const [SelectedMeetContextProvider, useSelectedMeet] = createRequiredContext<SelectedMeetContextType>('SelectedMeet');

export { useSelectedMeet };

export function SelectedMeetProvider({ children }: { children: React.ReactNode }) {
  const [meetDetails, setMeetDetails] = useState<Meet | null>(null);
  const selectedMeet = meetDetails?.name ?? null;
  const shownMeet = useRef<Meet | null>(null);
  const list = useMutableResource({ resource: meetsListResource, params: NO_PARAMS, initialData: NO_MEETS });
  const { data: availableMeets, currentNetworkData: currentMeets, refreshed: listRefreshed } = list;
  const meetsState = meetsListState(list);
  const hasMeets = availableMeets.length > 0;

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

  const refreshAvailableMeets = useCallback(() => {
    const shownListRefreshed = listRefreshed.pipe(
      Effect.filterOrFail(Boolean, () => new MeetsListNotRefreshed({ message: 'The meets list could not be refreshed' })),
    );
    const refreshed = hasMeets ? meetsListResource.revalidate().pipe(Effect.asVoid) : shownListRefreshed.pipe(Effect.asVoid);
    return promised(refreshed.pipe(Effect.ensuring(expiredDownloadsCleared(currentMeets))));
  }, [currentMeets, hasMeets, listRefreshed]);

  useEffect(() => {
    const work = listRefreshed.pipe(bugsAsFailures, Effect.catch(logged('Error refreshing the meets list:')));
    const refreshInterval = setInterval(() => Effect.runFork(work), MEET_LIST_REFRESH_INTERVAL_MS);
    return () => clearInterval(refreshInterval);
  }, [listRefreshed]);

  const listSettled = !list.isInitialLoading && !list.isRefreshing;
  useEffect(() => {
    if (listSettled) Effect.runFork(expiredDownloadsCleared(currentMeets));
  }, [currentMeets, listSettled]);

  useEffect(() => {
    if (!selectedMeet) return;
    const manager = new SyncManager(selectedMeet);
    manager.start();
    return () => {
      manager.stopSync();
    };
  }, [selectedMeet]);

  const meetSelected = useCallback(
    (meet: MeetName) =>
      Effect.gen(function* () {
        const openAnotherMeet = () => {
          const next = chooseLaunchMeet(availableMeets, null, launchNow());
          if (next) openLaunchMeet(next);
          else showDetails(null);
        };

        const listed = availableMeets.find((candidate) => candidate.name === meet);
        const choiceStored = (details: Meet) => (listed ? listedMeetStored(meet) : unlistedMeetStored(meet, details));
        const previousDetails = shownMeet.current;
        if (previousDetails?.name === meet) return yield* choiceStored(previousDetails);

        const details =
          listed ?? (yield* meetByName(meet).pipe(bugsAsFailures, Effect.tapError(logged('Error looking up selected meet:'))));
        if (!details) {
          console.error('Selected meet not found in available meets');
          openAnotherMeet();
          yield* storedMeetForgotten;
          return yield* new SelectedMeetNotFound({ message: 'Selected meet not found in available meets' });
        }

        const detailsBeforeSelecting = shownMeet.current;
        const selected = Effect.gen(function* () {
          activateMeet(details);
          yield* choiceStored(details);
          warmMeet(meet);
        });
        yield* selected.pipe(
          bugsAsFailures,
          Effect.tapError(logged('Error saving selected meet:')),
          Effect.tapError(() =>
            Effect.sync(() => {
              if (detailsBeforeSelecting) activateMeet(detailsBeforeSelecting);
              else openAnotherMeet();
            }),
          ),
        );
      }),
    [availableMeets, activateMeet, openLaunchMeet, showDetails],
  );

  const setSelectedMeet = useCallback((meet: MeetName) => promised(meetSelected(meet)), [meetSelected]);

  const forceSync = useCallback(() => promised(selectionSynced(selectedMeet)), [selectedMeet]);

  const value = useMemo<SelectedMeetContextType>(
    () => ({
      selectedMeet,
      meetDetails,
      availableMeets,
      currentMeets,
      meetsState,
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
      currentMeets,
      meetsState,
      setSelectedMeet,
      isLoading,
      isResolvingStoredMeet,
      forceSync,
      refreshAvailableMeets,
    ],
  );

  return (
    <SelectedMeetContextProvider value={value}>
      {children}
    </SelectedMeetContextProvider>
  );
}
