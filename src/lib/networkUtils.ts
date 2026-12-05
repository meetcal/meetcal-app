import { addEventListener, fetch as fetchNetInfo, type NetInfoState } from '@react-native-community/netinfo';
import { isOfflineModeSimulated } from '@/config/development';
import { devLog } from './logger';

function isReachable(state: NetInfoState): boolean {
  if (state.isConnected === false) return false;
  return state.isInternetReachable !== false;
}

let lastKnownNetwork: boolean | null = null;
let lastCheckedAt = 0;
let inFlightCheck: Promise<boolean> | null = null;
const NETWORK_CACHE_MS = 3000;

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

export function subscribeToNetworkChanges(
  callback: (isConnected: boolean) => void
): () => void {
  if (isOfflineModeSimulated()) {
    return () => {};
  }

  return addEventListener(state => {
    callback(isReachable(state));
  });
}
