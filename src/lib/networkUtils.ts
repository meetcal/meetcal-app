import { addEventListener, configure, refresh, type NetInfoState } from '@react-native-community/netinfo';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import type * as Fiber from 'effect/Fiber';
import { AppState } from 'react-native';

import { isOfflineModeSimulated } from '@/config/development';
import { callApi, SERVER_PING } from '@/lib/api/transport';
import { joined, startFlight, type Flights } from '@/lib/data/flights';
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
const resolutionListeners = new Set<{ notify: ResolutionListener; retry: () => void }>();
const observed = (status: Reachability | null) => (status === null || status === 'unknown' ? null : status === 'online');

function publishResolution(online: boolean | null) {
  for (const { notify } of resolutionListeners) notify(online);
}

export function retryPendingAccountChecks() {
  for (const { retry } of resolutionListeners) retry();
}

let latest: Observation | null = null;
let requestFallback: Reachability | null = null;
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
  requestFallback = status;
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

type NativeRead = { event: typeof nextStatus; answer?: NetInfoState };
const refreshed = attempting(refresh);
const nativeReads: Flights<NetInfoState, Effect.Error<typeof refreshed>, NativeRead> = new Map();
const pendingReports = new WeakMap<NetInfoState, Deferred.Deferred<boolean>>();
const staleReports = new WeakSet<NetInfoState>();
let reportGeneration = 0;
let lastPending: Deferred.Deferred<boolean> | null = null;
let receiving: { state: NetInfoState; decision: Deferred.Deferred<boolean> } | null = null;
const startedAt = Date.now();
const endOfNativeReport = Effect.promise(() => Promise.resolve());
let interfaceConnected: boolean | null = null;
let startup: 'listening' | 'checking' | 'finished' = 'listening';

function supersedePendingReports() {
  reportGeneration += 1;
  lastPending = null;
  receiving = null;
}

const disagree = (previous: boolean | null, next: boolean | null) =>
  previous !== null && next !== null && previous !== next;

function acceptStatus(state: NetInfoState) {
  staleReports.delete(state);
  const status = reachability(state);
  const contradicted =
    disagree(interfaceConnected, state.isConnected) || disagree(observed(latest?.status ?? null), observed(status));
  interfaceConnected = state.isConnected;
  releaseChecks(remember(status));
  if (contradicted && startup === 'listening' && recent(startedAt) && !isOfflineModeSimulated()) {
    startup = 'checking';
    const pending = nativeReads.get('refresh');
    Effect.runFork(Effect.gen(function* () {
      if (pending) yield* Effect.result(pending.result.pipe(Effect.timeout(REACHABILITY_TIMEOUT_MS)));
      yield* endOfNativeReport;
      yield* Effect.sleep(0);
      if (startup !== 'checking' || !recent(startedAt)) return;
      startup = 'finished';
      yield* joined(checks, 'reachability', checked(nextStatus));
    }));
  }
}

addEventListener((state) => {
  if (receiving) {
    pendingReports.delete(receiving.state);
    staleReports.add(receiving.state);
    receiving.state = state;
    pendingReports.set(state, receiving.decision);
    return;
  }
  if (!nativeReads.size) {
    supersedePendingReports();
    return acceptStatus(state);
  }
  const superseded = [...nativeReads.values()].map(({ details }) => details).filter((read) => read.event !== nextStatus);
  const current = reportGeneration;
  const decision = Deferred.makeUnsafe<boolean>();
  const batch = { state, decision };
  receiving = batch;
  lastPending = decision;
  pendingReports.set(state, decision);
  Effect.runFork(Effect.gen(function* () {
    yield* endOfNativeReport;
    if (receiving === batch) receiving = null;
    if (superseded.length) yield* Effect.sleep(0);
    const fresh = reportGeneration === current && !superseded.some((read) => read.answer === batch.state);
    if (lastPending === decision) lastPending = null;
    pendingReports.delete(batch.state);
    if (fresh) acceptStatus(batch.state);
    else staleReports.add(batch.state);
    Deferred.doneUnsafe(decision, Effect.succeed(fresh));
  }));
});

const refreshSample = (event: typeof nextStatus) => Effect.withFiber(({ context }) => {
  const key = nativeReads.has('refresh') ? 'queued' : 'refresh';
  const queued = nativeReads.get(key);
  if (queued) return queued.result;
  const read: NativeRead = { event };
  const sample = refreshed.pipe(Effect.tap((answer) => Effect.sync(() => { read.answer = answer; })));
  return startFlight(context, nativeReads, key, sample, read);
});

const nativeStatus = Effect.fnUntraced(function* (event: typeof nextStatus) {
  const state = yield* refreshSample(event);
  const pending = pendingReports.get(state);
  if (pending && !(yield* Deferred.await(pending))) return null;
  return reachability(state);
});

const checked = (event: Deferred.Deferred<Reachability>) =>
  nativeStatus(event).pipe(
    Effect.repeat({ while: (status) => status === null && event === nextStatus, times: 1 }),
    Effect.raceFirst(Deferred.await(event)),
    Effect.timeout(REACHABILITY_TIMEOUT_MS),
    Effect.map((status) => (event === nextStatus ? remember(status ?? 'unknown') : latest?.status ?? 'unknown')),
    Effect.tapCause(() => Effect.sync(() => {
      if (event !== nextStatus || !latest) return;
      latest = null;
      forgetConfirmation('unknown');
      publishResolution(null);
    })),
    Effect.ensuring(Effect.sync(() => {
      if (event === nextStatus) nextStatus = Deferred.makeUnsafe<Reachability>();
    })),
    bugsAsFailures,
    Effect.catch(loggedAs(null, 'Error checking network availability:')),
  );

const sampledStatus = Effect.suspend(() => {
  if (isOfflineModeSimulated()) {
    devLog('[DEV] Simulating offline mode');
    return Effect.succeed('offline' as const);
  }

  if (latest && recent(latest.checkedAt)) return Effect.succeed(latest.status);
  return joined(checks, 'reachability', checked(nextStatus));
});

const reportsSettled = Effect.gen(function* () {
  while (lastPending) yield* Deferred.await(lastPending);
});

const networkStatus = Effect.andThen(reportsSettled, sampledStatus);

const available = (status: Reachability | null) => (status ?? requestFallback) !== 'offline';
const confirmed = () => confirmedAt !== null && recent(confirmedAt);

export const networkAvailable = networkStatus.pipe(Effect.map(available));

export function stillOffline() {
  return isOfflineModeSimulated() || (lastPending === null && latest?.status === 'offline');
}

const serverReached = (lost: Deferred.Deferred<boolean | null>) =>
  Effect.tryPromise((signal) => callApi({ ...SERVER_PING, signal })).pipe(
    Effect.flatMap((answer) => answer === 1 ? Effect.as(reportsSettled, true) : Effect.succeed(null)),
    Effect.timeout(REACHABILITY_TIMEOUT_MS),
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
  startup = 'finished';
  supersedePendingReports();
  latest = null;
  requestFallback = null;
  forgetConfirmation('unknown');
  releaseChecks('unknown');
  publishResolution(null);
  Effect.runFork(networkStatus);
});

type NetworkListener = (online: boolean) => void;

function listen(report: (status: Reachability) => void, initial: Effect.Effect<void> = Effect.void): () => void {
  let listening = true;
  const notify = (state: NetInfoState) => {
    if (!listening || staleReports.has(state)) return;
    const pending = pendingReports.get(state);
    if (!pending) return report(reachability(state));
    Effect.runFork(Deferred.await(pending).pipe(Effect.map((fresh) => {
      if (listening && fresh && !staleReports.has(state)) report(reachability(state));
    })));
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
  const subscription = { notify, retry: listener };
  resolutionListeners.add(subscription);
  if (confirmed()) notify(true);
  else if (latest?.status === 'offline' && recent(latest.checkedAt)) notify(false);
  else if (previous === false && latest?.status !== 'offline') notify(null);
  return () => { resolutionListeners.delete(subscription); };
}

export const RECONNECT_REFETCH_JITTER_MAX_MS = 1500;

export function reconnectRefetchDelayMs(random: () => number = Math.random): number {
  const value = Math.floor(random() * RECONNECT_REFETCH_JITTER_MAX_MS);
  return Math.min(Math.max(value, 0), RECONNECT_REFETCH_JITTER_MAX_MS - 1);
}

export type ReconnectOptions = { jitter?: boolean };

export function onReconnect(listener: () => void, { jitter = true }: ReconnectOptions = {}): () => void {
  let wasConnected = observed(requestFallback);
  let waiting: Fiber.Fiber<void, unknown> | null = null;
  const retry = Effect.sync(() => {
    waiting = null;
    listener();
  }).pipe(bugsReported('Error retrying after reconnect:'));
  const unsubscribe = listen((status) => {
    const online = observed(status);
    if (online === null) return;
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
