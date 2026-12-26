import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Result from 'effect/Result';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import type { Meet } from '@/data/types/meet';
import type { MutableResourceState } from '@/hooks/useMutableResource';
import { meetByName } from '@/lib/api/meets-api';
import { awaitServerClock, getTrustedNow } from '@/lib/api/server-clock';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { primeScheduleCache, primeScheduleFetch } from '@/lib/database/schedule-resource';
import { logged, loggedAs } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import {
  decideAfterFreshList,
  decideAfterShownMeetLookup,
  decideAfterStoredMeetLookup,
  decideBeforeAnyList,
  decideFromFirstList,
  isMeetCompleted,
  type LaunchDecision,
} from '@/lib/launch-meet';
import { meetDetailsStored, storedMeetDetails, storedMeetForgotten, storedMeetName } from '@/lib/selected-meet-store';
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

const meetForLaunch = (name: string) =>
  meetByName(name).pipe(
    Effect.tap((meet) => (meet && getTrustedNow() === null && isMeetCompleted(meet, launchNow()) ? awaitServerClock() : Effect.void)),
    bugsAsFailures,
  );

const schedulePrimed = (name: string | null) =>
  Effect.sync(() => {
    if (!name) return;
    primeScheduleCache(name);
    primeScheduleFetch(name);
  });

const storedSelectionRead = Effect.gen(function* () {
  const [name, details] = yield* Effect.all([storedMeetName.pipe(Effect.tap(schedulePrimed)), Effect.result(storedMeetDetails)], {
    concurrency: 'unbounded',
  });
  return { name, detailsRaw: yield* Effect.fromResult(details) };
}).pipe(
  bugsAsFailures,
  Effect.catch(loggedAs<StoredSelection>({ name: null, detailsRaw: null }, 'Error reading the stored meet:')),
);

const storedMeetFound = (name: string, detailsRaw: string | null): Effect.Effect<StoredMeetLookup> =>
  meetForLaunch(name).pipe(
    Effect.match({
      onSuccess: (found) => ({ found, lookupFailed: false }),
      onFailure: () => ({ found: parseStoredMeetNamed(detailsRaw, name), lookupFailed: true }),
    }),
  );

const joinedOnce = <A>(started: RefObject<Fiber.Fiber<A> | null>, work: () => Effect.Effect<A>): Effect.Effect<A> =>
  Effect.suspend(() => Fiber.join((started.current ??= Effect.runFork(work()))));

export function useLaunchMeet({ list, shownMeet, openMeet, updateShownDetails }: LaunchMeetOptions) {
  const [isLoading, setIsLoading] = useState(true);
  const [isResolvingStoredMeet, setIsResolvingStoredMeet] = useState(false);
  const storedSelection = useRef<Fiber.Fiber<StoredSelection> | null>(null);
  const lookupBeforeAnyList = useRef<Fiber.Fiber<StoredMeetLookup> | null>(null);
  const openedFromCachedList = useRef<Meet | null>(null);
  const [inOrder] = useState(createWriteChain);

  const apply = useCallback(
    (decision: LaunchDecision, isCurrent: () => boolean) =>
      Effect.gen(function* () {
        if (decision.clearStored) yield* storedMeetForgotten;
        if (!isCurrent()) return;
        if (decision.select) openMeet(decision.select);
        if (decision.persistDetails) yield* meetDetailsStored(decision.persistDetails);
      }),
    [openMeet],
  );

  const launch = useCallback(
    (meets: Meet[], fromCache: boolean) =>
      Effect.gen(function* () {
        const nothingShown = () => shownMeet.current === null;
        const stored = yield* joinedOnce(storedSelection, () => storedSelectionRead);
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
          if (persistDetails) yield* meetDetailsStored(persistDetails);
          return;
        }

        if (meets.length > 0) {
          setIsResolvingStoredMeet(true);
          setIsLoading(false);
        }
        const earlyLookup = lookupBeforeAnyList.current && (yield* Fiber.join(lookupBeforeAnyList.current));
        const askAgain = earlyLookup?.lookupFailed === true && meets.length > 0;
        const lookup = earlyLookup && !askAgain ? earlyLookup : yield* storedMeetFound(lookUpStoredMeet, stored.detailsRaw);
        if (!nothingShown()) return;
        const decision = decideAfterStoredMeetLookup({ stored: lookUpStoredMeet, ...lookup, meets, now: launchNow() });
        if (fromCache && !decision.persistDetails) openedFromCachedList.current = decision.select;
        yield* apply(decision, nothingShown);
      }),
    [apply, openMeet, shownMeet],
  );

  const openStoredMeetBeforeAnyList = useCallback(
    () =>
      Effect.gen(function* () {
        const nothingShown = () => shownMeet.current === null;
        const { name, detailsRaw } = yield* joinedOnce(storedSelection, () => storedSelectionRead);
        if (!name || !nothingShown()) return;

        const { found } = yield* joinedOnce(lookupBeforeAnyList, () => storedMeetFound(name, detailsRaw));
        const decision = decideBeforeAnyList(found, launchNow());
        if (!decision || !nothingShown()) return;
        startupTiming.setFlags({ meetsCacheHit: false, neededMeetLookup: true });
        setIsLoading(false);
        yield* apply(decision, nothingShown);
      }),
    [apply, shownMeet],
  );

  const followFreshList = useCallback(
    (shown: Meet, freshMeets: Meet[]) =>
      Effect.gen(function* () {
        const stillShown = () => shownMeet.current === shown;
        const storedDetailsRaw = yield* storedMeetDetails;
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
          if (decision.persistDetails) yield* meetDetailsStored(decision.persistDetails);
          return;
        }

        const lookup = yield* Effect.result(meetForLaunch(shown.name));
        if (Result.isFailure(lookup) || !stillShown()) return;
        openedFromCachedList.current = null;
        yield* apply(decideAfterShownMeetLookup({ found: lookup.success, freshMeets, now: launchNow() }), stillShown);
      }),
    [apply, shownMeet, updateShownDetails],
  );

  useEffect(() => {
    storedSelection.current ??= Effect.runFork(storedSelectionRead);
  }, []);

  const { data: meets, source, isInitialLoading, nothingStored } = list;
  const isWaitingForAnyList = isInitialLoading && nothingStored;
  useEffect(() => {
    if (!isWaitingForAnyList) return;
    Effect.runFork(
      openStoredMeetBeforeAnyList().pipe(
        bugsAsFailures,
        Effect.catch(logged('Error opening the stored meet before the meets list:')),
      ),
    );
  }, [isWaitingForAnyList, openStoredMeetBeforeAnyList]);

  useEffect(() => {
    if (isInitialLoading) return;
    const listTaken = Effect.suspend(() => {
      const shown = shownMeet.current;
      if (shown === null) return launch(meets, source === 'cache');
      return source === 'network' ? followFreshList(shown, meets) : Effect.void;
    }).pipe(
      bugsAsFailures,
      Effect.catch(logged('Error choosing the meet to show:')),
      Effect.ensuring(
        Effect.sync(() => {
          setIsLoading(false);
          setIsResolvingStoredMeet(false);
        }),
      ),
    );
    Effect.runFork(inTurn(inOrder, listTaken));
  }, [followFreshList, inOrder, isInitialLoading, launch, meets, shownMeet, source]);

  return { isLoading, isResolvingStoredMeet };
}
