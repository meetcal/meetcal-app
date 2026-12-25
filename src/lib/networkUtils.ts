import { addEventListener, configure, fetch as fetchNetInfo, type NetInfoState } from '@react-native-community/netinfo';
import { isOfflineModeSimulated } from '@/config/development';
import { devLog } from './logger';

const REACHABILITY_TIMEOUT_MS = 3000;

function isReachable(state: NetInfoState): boolean {
  if (state.isConnected === false) return false;
  return state.isInternetReachable !== false;
}

let lastKnownNetwork: boolean | null = null;
let lastCheckedAt = 0;
let inFlightCheck: Promise<boolean> | null = null;
const NETWORK_CACHE_MS = 3000;

configure({
  reachabilityUrl: 'https://clients3.google.com/generate_204',
  reachabilityRequestTimeout: REACHABILITY_TIMEOUT_MS,
  reachabilityShortTimeout: REACHABILITY_TIMEOUT_MS,
  useNativeReachability: true,
});

addEventListener(state => {
  lastKnownNetwork = isReachable(state);
  lastCheckedAt = Date.now();
});

export async function isNetworkAvailable(): Promise<boolean> {
  if (isOfflineModeSimulated()) {
    devLog('[DEV] Simulating offline mode');
    return false;
  }

  try {
    const now = Date.now();
    if (lastKnownNetwork !== null && now - lastCheckedAt < NETWORK_CACHE_MS) {
      return lastKnownNetwork;
    }

    if (inFlightCheck) {
      return await inFlightCheck;
    }

    inFlightCheck = fetchNetInfo()
      .then(state => {
        const isConnectedAndReachable = isReachable(state);
        lastKnownNetwork = isConnectedAndReachable;
        lastCheckedAt = Date.now();
        return isConnectedAndReachable;
      })
      .finally(() => {
        inFlightCheck = null;
      });

    return await inFlightCheck;
  } catch (error) {
    console.error('Error checking network availability:', error);
    if (lastKnownNetwork !== null) {
      return lastKnownNetwork;
    }
    return true;
  }
}

function subscribeToNetworkChanges(
  callback: (isConnected: boolean) => void
): () => void {
  if (isOfflineModeSimulated()) {
    return () => {};
  }

  return addEventListener(state => {
    callback(isReachable(state));
  });
}

export function watchNetworkStatus(listener: (isConnected: boolean) => void): () => void {
  let stopped = false;
  let reported: boolean | null = null;
  const report = (isConnected: boolean) => {
    if (stopped || reported === isConnected) return;
    reported = isConnected;
    listener(isConnected);
  };

  const unsubscribe = subscribeToNetworkChanges(report);
  void isNetworkAvailable().then((isConnected) => {
    if (reported === null) report(isConnected);
  });

  return () => {
    stopped = true;
    unsubscribe();
  };
}

export const RECONNECT_REFETCH_JITTER_MAX_MS = 1500;

export function reconnectRefetchDelayMs(random: () => number = Math.random): number {
  const value = Math.floor(random() * RECONNECT_REFETCH_JITTER_MAX_MS);
  return Math.min(Math.max(value, 0), RECONNECT_REFETCH_JITTER_MAX_MS - 1);
}

export type ReconnectOptions = { jitter?: boolean };

export function onReconnect(listener: () => void, { jitter = true }: ReconnectOptions = {}): () => void {
  let wasConnected: boolean | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const unsubscribe = subscribeToNetworkChanges((isConnected) => {
    const cameBack = isConnected && wasConnected === false;
    wasConnected = isConnected;
    if (!cameBack || timer !== null) return;
    if (!jitter) {
      listener();
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      listener();
    }, reconnectRefetchDelayMs());
  });

  return () => {
    if (timer !== null) clearTimeout(timer);
    unsubscribe();
  };
}
