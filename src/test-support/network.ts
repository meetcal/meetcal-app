import * as NetInfo from '@react-native-community/netinfo';
import type { NetInfoState } from '@react-native-community/netinfo';

type NetInfoMock = { fetch: jest.Mock; refresh: jest.Mock; __listeners: Set<(state: NetInfoState) => void> };

const netInfo = NetInfo as unknown as NetInfoMock;

const CONNECTED = { isConnected: true, isInternetReachable: true, type: 'wifi', details: null } as unknown as NetInfoState;
const DISCONNECTED = { isConnected: false, isInternetReachable: false, type: 'none', details: null } as unknown as NetInfoState;
const UNDECIDED: NetInfoState = { isConnected: true, isInternetReachable: null, type: NetInfo.NetInfoStateType.unknown, details: null };

export function setNetInfoState(state: NetInfoState): void {
  netInfo.fetch.mockResolvedValue(state);
  netInfo.refresh.mockResolvedValue(state);
  for (const listener of [...netInfo.__listeners]) listener(state);
}

export function setConnected(isConnected: boolean | null): void {
  setNetInfoState(isConnected === null ? UNDECIDED : isConnected ? CONNECTED : DISCONNECTED);
}

export function dropAndRestoreConnection(): void {
  setConnected(false);
  setConnected(true);
}

export function networkListenerCount(): number {
  return netInfo.__listeners.size;
}
