import { NativeModules, Platform } from 'react-native';

import { promised } from '@/test-support/promising';
import { hasWatchBridge, receivedWatchChanges, sendWatchSnapshot, subscribeToWatchChanges } from '@/utils/watchBridge';
import { WATCH_CHANGES_EVENT, type WatchSnapshot } from '@/utils/watchContract';

const snapshot: WatchSnapshot = {
  sent_at_ms: 1,
  user_id: 'user_1',
  selected_meet: 'Test Open',
  time_zone: 'America/Denver',
  saved_sessions: [],
  handled_changes: ['change-1'],
};

const native = {
  updateSnapshot: jest.fn(),
  receivedChanges: jest.fn(),
  addListener: jest.fn(),
  removeListeners: jest.fn(),
};

describe('the watch bridge', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    NativeModules.WatchSync = native;
    jest.replaceProperty(Platform, 'OS', 'ios');
  });

  afterEach(() => {
    delete NativeModules.WatchSync;
    jest.restoreAllMocks();
  });

  it('sends the whole snapshot as the JSON the native module stores', () => {
    sendWatchSnapshot(snapshot);

    expect(JSON.parse(native.updateSnapshot.mock.calls[0]?.[0])).toEqual(snapshot);
  });

  it('reports a snapshot the native module refused without stopping the caller', () => {
    const warned = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const refusal = new Error('session not activated');
    native.updateSnapshot.mockImplementation(() => {
      throw refusal;
    });

    expect(() => sendWatchSnapshot(snapshot)).not.toThrow();
    expect(warned).toHaveBeenCalledWith(expect.any(String), refusal);
  });

  it('keeps a failed read apart from an empty one', async () => {
    native.receivedChanges.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('unreadable'));

    await expect(promised(receivedWatchChanges)).resolves.toEqual([]);
    await expect(promised(receivedWatchChanges)).rejects.toThrow('unreadable');
  });

  it('listens for watch changes until it is told to stop', () => {
    const stop = subscribeToWatchChanges(jest.fn());

    expect(native.addListener).toHaveBeenCalledWith(WATCH_CHANGES_EVENT);
    expect(native.removeListeners).not.toHaveBeenCalled();
    stop();
    expect(native.removeListeners).toHaveBeenCalledWith(1);
  });

  it.each([
    ['on Android', () => jest.replaceProperty(Platform, 'OS', 'android')],
    ['in a build without the native module', () => { delete NativeModules.WatchSync; }],
  ])('does nothing %s', async (_where, arrange) => {
    arrange();

    expect(hasWatchBridge()).toBe(false);
    sendWatchSnapshot(snapshot);
    subscribeToWatchChanges(jest.fn())();
    await expect(promised(receivedWatchChanges)).resolves.toBeNull();
    expect(native.updateSnapshot).not.toHaveBeenCalled();
    expect(native.addListener).not.toHaveBeenCalled();
  });
});
