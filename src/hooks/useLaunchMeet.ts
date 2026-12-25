import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import type { Meet } from '@/data/types/meet';
import type { MutableResourceState } from '@/hooks/useMutableResource';
import { fetchApiMeetByName } from '@/lib/api/meets-api';
import { awaitServerClock, getTrustedNow } from '@/lib/api/server-clock';
import { primeScheduleCache, primeScheduleFetch } from '@/lib/database/schedule-resource';
import {
  decideAfterFreshList,
  decideAfterShownMeetLookup,
  decideAfterStoredMeetLookup,
  decideBeforeAnyList,
  decideFromFirstList,
  isMeetCompleted,
  type LaunchDecision,
} from '@/lib/launch-meet';
import {
  forgetStoredMeet,
  readStoredMeetDetails,
  readStoredMeetName,
  storeMeetDetails,
} from '@/lib/selected-meet-store';
import { startupTiming } from '@/lib/startup-timing';
import { parseStoredMeetNamed } from '@/lib/stored-meet';

type StoredSelection = { name: string | null; detailsRaw: string | null };

type StoredMeetLookup = { found: Meet | null; lookupFailed: boolean };

type MeetsList = Pick<MutableResourceState<Meet[]>, 'data' | 'source' | 'isInitialLoading' | 'nothingStored'>;

type LaunchMeetOptions = {
  list: MeetsList;
  shownMeet: RefObject<Meet | null>;
  openMeet: (meet: Meet) => void;
  updateShownDetails: (meet: Meet) => void;
};

export function launchNow(): Date {
  return getTrustedNow() ?? new Date();
}

async function lookUpMeetForLaunch(name: string): Promise<Meet | null> {
  const meet = await fetchApiMeetByName(name);
  if (meet && getTrustedNow() === null && isMeetCompleted(meet, launchNow())) await awaitServerClock();
  return meet;
}

async function readStoredSelection(): Promise<StoredSelection> {
  try {
    const [name, detailsRaw] = await Promise.all([
      readStoredMeetName().then((stored) => {
        if (stored) {
          primeScheduleCache(stored);
          primeScheduleFetch(stored);
        }
        return stored;
      }),
      readStoredMeetDetails(),
    ]);
    return { name, detailsRaw };
  } catch (error) {
    console.error('Error reading the stored meet:', error);
    return { name: null, detailsRaw: null };
  }
}

function findStoredMeet(name: string, detailsRaw: string | null): Promise<StoredMeetLookup> {
  return lookUpMeetForLaunch(name).then(
    (found) => ({ found, lookupFailed: false }),
    () => ({ found: parseStoredMeetNamed(detailsRaw, name), lookupFailed: true }),
  );
}

export function useLaunchMeet({ list, shownMeet, openMeet, updateShownDetails }: LaunchMeetOptions) {
  const [isLoading, setIsLoading] = useState(true);
  const [isResolvingStoredMeet, setIsResolvingStoredMeet] = useState(false);
  const storedSelection = useRef<Promise<StoredSelection> | null>(null);
  const lookupBeforeAnyList = useRef<Promise<StoredMeetLookup> | null>(null);
  const openedFromCachedList = useRef<Meet | null>(null);
  const work = useRef(Promise.resolve());

  const apply = useCallback(
    async (decision: LaunchDecision, isCurrent: () => boolean) => {
      if (decision.clearStored) await forgetStoredMeet();
      if (!isCurrent()) return;
      if (decision.select) openMeet(decision.select);
      if (decision.persistDetails) await storeMeetDetails(decision.persistDetails);
    },
    [openMeet],
  );

  const launch = useCallback(
    async (meets: Meet[], fromCache: boolean) => {
      const nothingShown = () => shownMeet.current === null;
      const stored = await (storedSelection.current ??= readStoredSelection());
      if (!nothingShown()) return;

      const { select, lookUpStoredMeet, persistDetails } = decideFromFirstList({
        meets,
        fromCache,
        stored: stored.name,
        storedDetailsRaw: stored.detailsRaw,
        now: launchNow(),
      });
      startupTiming.setFlags({ meetsCacheHit: fromCache, neededMeetLookup: lookUpStoredMeet !== null });
      if (lookUpStoredMeet === null) {
        if (select) openMeet(select);
        if (fromCache) {
          openedFromCachedList.current = select;
          startupTiming.mark('meetsPaintedFromCache');
        }
        if (persistDetails) await storeMeetDetails(persistDetails);
        return;
      }

      if (meets.length > 0) {
        setIsResolvingStoredMeet(true);
        setIsLoading(false);
      }
      const earlyLookup = await lookupBeforeAnyList.current;
      const askAgain = earlyLookup?.lookupFailed === true && meets.length > 0;
      const lookup = earlyLookup && !askAgain ? earlyLookup : await findStoredMeet(lookUpStoredMeet, stored.detailsRaw);
      if (!nothingShown()) return;
      const decision = decideAfterStoredMeetLookup({ stored: lookUpStoredMeet, ...lookup, meets, now: launchNow() });
      if (fromCache && !decision.persistDetails) openedFromCachedList.current = decision.select;
      await apply(decision, nothingShown);
    },
    [apply, openMeet, shownMeet],
  );

  const openStoredMeetBeforeAnyList = useCallback(async () => {
    const nothingShown = () => shownMeet.current === null;
    const { name, detailsRaw } = await (storedSelection.current ??= readStoredSelection());
    if (!name || !nothingShown()) return;

    const { found } = await (lookupBeforeAnyList.current ??= findStoredMeet(name, detailsRaw));
    const decision = decideBeforeAnyList(found, launchNow());
    if (!decision || !nothingShown()) return;
    startupTiming.setFlags({ meetsCacheHit: false, neededMeetLookup: true });
    setIsLoading(false);
    await apply(decision, nothingShown);
  }, [apply, shownMeet]);

  const followFreshList = useCallback(
    async (shown: Meet, freshMeets: Meet[]) => {
      const stillShown = () => shownMeet.current === shown;
      const storedDetailsRaw = await readStoredMeetDetails();
      if (!stillShown()) return;

      const decision = decideAfterFreshList({
        freshMeets,
        shown,
        launchedFromCachedList: openedFromCachedList.current === shown,
        storedDetailsRaw,
      });
      if (decision.kind === 'keepShownMeet') return;
      if (decision.kind === 'listed') {
        openedFromCachedList.current = null;
        if (decision.newDetails) updateShownDetails(decision.newDetails);
        if (decision.persistDetails) await storeMeetDetails(decision.persistDetails);
        return;
      }

      let found: Meet | null;
      try {
        found = await lookUpMeetForLaunch(shown.name);
      } catch {
        return;
      }
      if (!stillShown()) return;
      openedFromCachedList.current = null;
      await apply(decideAfterShownMeetLookup({ found, freshMeets, now: launchNow() }), stillShown);
    },
    [apply, shownMeet, updateShownDetails],
  );

  useEffect(() => {
    storedSelection.current ??= readStoredSelection();
  }, []);

  const { data: meets, source, isInitialLoading, nothingStored } = list;
  const isWaitingForAnyList = isInitialLoading && nothingStored;
  useEffect(() => {
    if (!isWaitingForAnyList) return;
    openStoredMeetBeforeAnyList().catch((error: unknown) => {
      console.error('Error opening the stored meet before the meets list:', error);
    });
  }, [isWaitingForAnyList, openStoredMeetBeforeAnyList]);

  useEffect(() => {
    if (isInitialLoading) return;
    const takeList = async () => {
      const shown = shownMeet.current;
      try {
        if (shown === null) await launch(meets, source === 'cache');
        else if (source === 'network') await followFreshList(shown, meets);
      } catch (error) {
        console.error('Error choosing the meet to show:', error);
      } finally {
        setIsLoading(false);
        setIsResolvingStoredMeet(false);
      }
    };
    work.current = work.current.then(takeList);
  }, [followFreshList, isInitialLoading, launch, meets, shownMeet, source]);

  return { isLoading, isResolvingStoredMeet };
}
