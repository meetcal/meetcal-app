import React from 'react';
import { act, create } from 'react-test-renderer';
import { useIsOffline, type OfflineStatus } from './useIsOffline';
import { watchNetworkStatus } from '@/lib/networkUtils';

jest.mock('@/lib/networkUtils', () => jest.requireActual('@/test-support/mocked-network'));

it('reports online until the first check, then follows every status, and stops watching on unmount', () => {
  let notify!: (connected: boolean) => void;
  const stop = jest.fn();
  jest.mocked(watchNetworkStatus).mockImplementation((listener) => {
    notify = listener;
    return stop;
  });
  let status!: OfflineStatus;
  function Harness() {
    status = useIsOffline();
    return null;
  }
  let tree!: ReturnType<typeof create>;
  act(() => { tree = create(<Harness />); });
  expect(status).toEqual({ isOffline: false, hasChecked: false });
  act(() => { notify(false); });
  expect(status).toEqual({ isOffline: true, hasChecked: true });
  act(() => { notify(true); });
  expect(status).toEqual({ isOffline: false, hasChecked: true });
  act(() => { tree.unmount(); });
  expect(stop).toHaveBeenCalledTimes(1);
});
