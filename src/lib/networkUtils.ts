import { addEventListener, configure, fetch as fetchNetInfo, type NetInfoState } from '@react-native-community/netinfo';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import type * as Fiber from 'effect/Fiber';

import { isOfflineModeSimulated } from '@/config/development';
import { joined, type Flights } from '@/lib/data/flights';
import { loggedAs } from '@/lib/device-storage';
import { attempting, bugsAsFailures, bugsReported } from '@/lib/effects';
import { devLog } from './logger';

const REACHABILITY_TIMEOUT_MS = 3000;
const NETWORK_CACHE_MS = 3000;

function isReachable(state: NetInfoState): boolean {
  if (state.isConnected === false) return false;
  return state.isInternetReachable !== false;
}

type Observation = { online: boolean; checkedAt: number };

let latest: Observation | null = null;
let nextStatus = Deferred.makeUnsafe<boolean>();
const checks: Flights<boolean, never> = new Map();

function remember(online: boolean): boolean {
  latest = { online, checkedAt: Date.now() };
  return online;
}

configure({
  reachabilityUrl: 'https://clients3.google.com/generate_204',
  reachabilityRequestTimeout: REACHABILITY_TIMEOUT_MS,
  reachabilityShortTimeout: REACHABILITY_TIMEOUT_MS,
  useNativeReachability: true,
});

addEventListener((state) => {
  const online = remember(isReachable(state));
  const pending = nextStatus;
  nextStatus = Deferred.makeUnsafe<boolean>();
  checks.clear();
  Deferred.doneUnsafe(pending, Effect.succeed(online));
});

const checked = (previous: Observation | null) =>
  attempting(() => fetchNetInfo()).pipe(
    Effect.map(isReachable),
    Effect.raceFirst(Deferred.await(nextStatus)),
    Effect.timeout(REACHABILITY_TIMEOUT_MS),
    Effect.map((online) => (latest && latest !== previous ? latest.online : remember(online))),
    bugsAsFailures,
    Effect.catch((failure) => loggedAs(latest?.online ?? true, 'Error checking network availability:')(failure)),
  );

export const networkAvailable = Effect.suspend(() => {
  if (isOfflineModeSimulated()) {
    devLog('[DEV] Simulating offline mode');
    return Effect.succeed(false);
  }

  if (latest) {
    const age = Date.now() - latest.checkedAt;
    if (age >= 0 && age < NETWORK_CACHE_MS) return Effect.succeed(latest.online);
  }
  return joined(checks, 'reachability', checked(latest));
});

type NetworkListener = (online: boolean) => void;

function listen(report: NetworkListener, initial: Effect.Effect<void> = Effect.void): () => void {
  let listening = true;
  const notify = (state: NetInfoState) => {
    if (listening) report(isReachable(state));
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
  return listen(report, initial);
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
  const unsubscribe = listen((online) => {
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
