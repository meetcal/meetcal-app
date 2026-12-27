import type * as Effect from 'effect/Effect';
import React from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { act, create } from 'react-test-renderer';

import { useDataWidgetRefresh } from './useDataWidgetRefresh';
import { dataWidgetsRefreshed } from '@/lib/data-widgets-refresh';
import { syncPremiumEntitlementHint } from '@/utils/dataWidgets';

let mockIsSubscribed: boolean | null = true;
let mockIsLoading = false;
const mockRefreshRan = jest.fn();

jest.mock('@/contexts/SubscriptionContext', () => ({
  useSubscription: () => ({ isSubscribed: mockIsSubscribed, isLoading: mockIsLoading }),
}));
jest.mock('@/lib/data-widgets-refresh', () => ({
  dataWidgetsRefreshed: jest.fn(() => jest.requireActual<typeof Effect>('effect/Effect').sync(mockRefreshRan)),
}));
jest.mock('@/utils/dataWidgets', () => ({
  syncPremiumEntitlementHint: jest.fn(),
}));

function Harness() {
  useDataWidgetRefresh();
  return null;
}

let listener: ((state: AppStateStatus) => void) | undefined;
const remove = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  mockIsSubscribed = true;
  mockIsLoading = false;
  listener = undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
    listener = handler as (state: AppStateStatus) => void;
    return { remove } as unknown as ReturnType<typeof AppState.addEventListener>;
  });
});

it('refreshes at mount and on each return to the foreground, and stops at unmount', () => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(<Harness />);
  });
  expect(dataWidgetsRefreshed).toHaveBeenCalledTimes(1);
  expect(dataWidgetsRefreshed).toHaveBeenLastCalledWith(true);

  act(() => listener?.('background'));
  expect(dataWidgetsRefreshed).toHaveBeenCalledTimes(1);
  act(() => listener?.('active'));
  expect(dataWidgetsRefreshed).toHaveBeenCalledTimes(2);
  expect(mockRefreshRan).toHaveBeenCalledTimes(2);

  act(() => tree.unmount());
  expect(remove).toHaveBeenCalledTimes(1);
});

it('mirrors the entitlement and refreshes the widgets as soon as RevenueCat answers', () => {
  mockIsSubscribed = null;
  mockIsLoading = true;
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(<Harness />);
  });
  expect(syncPremiumEntitlementHint).toHaveBeenLastCalledWith(null);
  expect(dataWidgetsRefreshed).toHaveBeenLastCalledWith(null);
  mockIsLoading = false;

  mockIsSubscribed = false;
  act(() => tree.update(<Harness />));
  expect(syncPremiumEntitlementHint).toHaveBeenLastCalledWith(false);
  expect(dataWidgetsRefreshed).toHaveBeenLastCalledWith(false);

  mockIsSubscribed = true;
  act(() => tree.update(<Harness />));
  expect(syncPremiumEntitlementHint).toHaveBeenLastCalledWith(true);
  expect(dataWidgetsRefreshed).toHaveBeenLastCalledWith(true);

  act(() => listener?.('active'));
  expect(dataWidgetsRefreshed).toHaveBeenLastCalledWith(true);
  act(() => tree.unmount());
});

it('locks the widgets and Siri when the entitlement stays unknown after loading', () => {
  mockIsSubscribed = null;
  mockIsLoading = false;
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(<Harness />);
  });
  expect(syncPremiumEntitlementHint).toHaveBeenLastCalledWith(false);
  expect(dataWidgetsRefreshed).toHaveBeenLastCalledWith(false);
  act(() => tree.unmount());
});
