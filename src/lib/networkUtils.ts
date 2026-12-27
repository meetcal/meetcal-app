import { addEventListener, configure, refresh, type NetInfoState } from '@react-native-community/netinfo';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import type * as Fiber from 'effect/Fiber';
import { AppState } from 'react-native';

import { isOfflineModeSimulated } from '@/config/development';
import { callApi, SERVER_PING } from '@/lib/api/transport';
import { joined, type Flights } from '@/lib/data/flights';
import { loggedAs } from '@/lib/device-storage';
import { attempting, bugsAsFailures, bugsReported } from '@/lib/effects';
import { devLog } from './logger';

const REACHABILITY_TIMEOUT_MS = 3000;
const NETWORK_CACHE_MS = 3000;

type Reachability = 'online' | 'offline' | 'unknown';

function reachability(state: NetInfoState): Reachability {
  if (state.isConnected === false || state.isInternetReachable === false) return 'offline';
  return state.isInternetReachable === true ? 'online' : 'unknown';
}

type Observation = { status: Reachability; checkedAt: number };
type ResolutionListener = (online: boolean | null) => void;
const resolutionListeners = new Set<ResolutionListener>();
const observed = (status: Reachability | null) => (status === null || status === 'unknown' ? null : status === 'online');

function publishResolution(online: boolean | null) {
  for (const listener of resolutionListeners) listener(online);
}

let latest: Observation | null = null;
let nextStatus = Deferred.makeUnsafe<Reachability>();
const checks: Flights<Reachability | null, never> = new Map();
const confirmations: Flights<boolean | null, never> = new Map();
let confirmedAt: number | null = null;
let confirmationLost = Deferred.makeUnsafe<boolean | null>();

function forgetConfirmation(status: Reachability) {
  confirmedAt = null;
  const pending = confirmationLost;
  confirmationLost = Deferred.makeUnsafe<boolean | null>();
  confirmations.clear();
  Deferred.doneUnsafe(pending, Effect.succeed(status === 'offline' ? false : null));
}

function remember(status: Reachability): Reachability {
  latest = { status, checkedAt: Date.now() };
  if (status !== 'online') forgetConfirmation(status);
  publishResolution(observed(status));
  return status;
}

function recent(checkedAt: number): boolean {
  const age = Date.now() - checkedAt;
  return age >= 0 && age < NETWORK_CACHE_MS;
}

configure({
  reachabilityUrl: 'https://clients3.google.com/generate_204',
  reachabilityRequestTimeout: REACHABILITY_TIMEOUT_MS,
  reachabilityShortTimeout: REACHABILITY_TIMEOUT_MS,
  useNativeReachability: true,
});

function releaseChecks(status: Reachability) {
  const pending = nextStatus;
  nextStatus = Deferred.makeUnsafe<Reachability>();
  checks.clear();
  Deferred.doneUnsafe(pending, Effect.succeed(status));
}

addEventListener((state) => releaseChecks(remember(reachability(state))));

const checked = (event: Deferred.Deferred<Reachability>) =>
  attempting(refresh).pipe(
    Effect.map(reachability),
    Effect.raceFirst(Deferred.await(event)),
    Effect.timeout(REACHABILITY_TIMEOUT_MS),
    Effect.map((status) => (event === nextStatus ? remember(status) : latest?.status ?? 'unknown')),
    bugsAsFailures,
    Effect.catch(loggedAs(null, 'Error checking network availability:')),
  );

const networkStatus = Effect.suspend(() => {
  if (isOfflineModeSimulated()) {
    devLog('[DEV] Simulating offline mode');
    return Effect.succeed('offline' as const);
  }

  if (latest && recent(latest.checkedAt)) return Effect.succeed(latest.status);
  return joined(checks, 'reachability', checked(nextStatus));
});

const available = (status: Reachability | null) => (status ?? latest?.status) !== 'offline';
const confirmed = () => confirmedAt !== null && recent(confirmedAt);

export const networkAvailable = networkStatus.pipe(Effect.map(available));

const serverReached = (lost: Deferred.Deferred<boolean | null>) =>
  Effect.tryPromise((signal) => callApi({ ...SERVER_PING, signal })).pipe(
    Effect.timeout(REACHABILITY_TIMEOUT_MS),
    Effect.map((answer) => (answer === 1 ? true : null)),
    Effect.raceFirst(Deferred.await(lost)),
    Effect.map((online) => {
      if (lost !== confirmationLost) return latest?.status === 'offline' ? false : null;
      if (online) {
        confirmedAt = Date.now();
        publishResolution(true);
      }
      return online;
    }),
    bugsAsFailures,
    Effect.catch(loggedAs(null, 'Could not confirm connectivity to MeetCal:')),
  );

export const networkObserved = networkStatus.pipe(
  Effect.flatMap((status) => {
    if (status !== 'online') return Effect.succeed(observed(status));
    if (confirmed()) return Effect.succeed(true);
    return joined(confirmations, 'ping', serverReached(confirmationLost));
  }),
);
export const networkConfirmed = networkObserved.pipe(Effect.map((online) => online === true));

AppState.addEventListener('change', (state) => {
  if (state !== 'active') return;
  latest = null;
  forgetConfirmation('unknown');
  releaseChecks('unknown');
  publishResolution(null);
  Effect.runFork(networkStatus);
});

type NetworkListener = (online: boolean) => void;

function listen(report: (status: Reachability) => void, initial: Effect.Effect<void> = Effect.void): () => void {
  let listening = true;
  const notify = (state: NetInfoState) => {
    if (listening) report(reachability(state));
  };
  const subscribed = Effect.acquireRelease(
    Effect.sync(() => (isOfflineModeSimulated() ? () => {} : addEventListener(notify))),
    (stop) => Effect.sync(stop),
  );
  const watch = subscribed.pipe(
    Effect.andThen(initial),
    Effect.andThen(Effect.never),
    Effect.scoped,
    bugsReported('Error watching network availability:'),
  );
  const watching = Effect.runFork(watch);
  return () => {
    listening = false;
    watching.interruptUnsafe();
  };
}

export function watchNetworkStatus(listener: NetworkListener): () => void {
  let reported: boolean | null = null;
  const report = (online: boolean) => {
    if (reported === online) return;
    reported = online;
    listener(online);
  };

  const initial = networkAvailable.pipe(
    Effect.map((online) => {
      if (reported === null) report(online);
    }),
  );
  return listen((status) => report(available(status)), initial);
}

export function onNetworkResolved(listener: () => void, previous?: boolean | null): () => void {
  if (isOfflineModeSimulated()) return () => {};
  const notify: ResolutionListener = (online) => {
    if (previous === undefined ? online === true : online !== previous) listener();
  };
  resolutionListeners.add(notify);
  if (confirmed()) notify(true);
  else if (latest?.status === 'offline' && recent(latest.checkedAt)) notify(false);
  else if (previous === false && latest?.status !== 'offline') notify(null);
  return () => { resolutionListeners.delete(notify); };
}

export const RECONNECT_REFETCH_JITTER_MAX_MS = 1500;

export function reconnectRefetchDelayMs(random: () => number = Math.random): number {
  const value = Math.floor(random() * RECONNECT_REFETCH_JITTER_MAX_MS);
  return Math.min(Math.max(value, 0), RECONNECT_REFETCH_JITTER_MAX_MS - 1);
}

export type ReconnectOptions = { jitter?: boolean };

export function onReconnect(listener: () => void, { jitter = true }: ReconnectOptions = {}): () => void {
  let wasConnected: boolean | null = null;
  let waiting: Fiber.Fiber<void, unknown> | null = null;
  const retry = Effect.sync(() => {
    waiting = null;
    listener();
  }).pipe(bugsReported('Error retrying after reconnect:'));
  const unsubscribe = listen((status) => {
    const online = available(status);
    const cameBack = online && wasConnected === false;
    wasConnected = online;
    if (!cameBack || waiting) return;
    if (!jitter) {
      listener();
      return;
    }
    waiting = Effect.runFork(Effect.andThen(Effect.sleep(reconnectRefetchDelayMs()), retry));
  });

  return () => {
    unsubscribe();
    waiting?.interruptUnsafe();
  };
}
