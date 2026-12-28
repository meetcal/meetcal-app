import * as Effect from 'effect/Effect';
import React from 'react';
import { Platform } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { siriTokenSynced, type SiriTokenState } from '@/lib/siri-token';
import { appStateChanges } from '@/test-support/app-state';
import { useSiriToken } from './useSiriToken';

const mockAuth = { isLoaded: true as boolean, isSignedIn: true as boolean, userId: 'user_a' as string | null, getToken: jest.fn(async () => 'clerk-token') };
const mockSubscription: { isSubscribed: boolean | null } = { isSubscribed: true };

jest.mock('@clerk/expo', () => ({ useAuth: () => mockAuth }));
jest.mock('@/contexts/SubscriptionContext', () => ({ useSubscription: () => mockSubscription }));
jest.mock('@/lib/siri-token', () => ({ siriTokenSynced: jest.fn() }));

function Harness() {
  useSiriToken();
  return null;
}

let tree: ReactTestRenderer | null = null;
const render = () =>
  act(() => {
    if (tree) tree.update(<Harness />);
    else tree = create(<Harness />);
  });

let changeAppState: ReturnType<typeof appStateChanges>;
const originalOS = Platform.OS;
const synced = jest.fn<void, [SiriTokenState]>();

beforeEach(() => {
  jest.mocked(siriTokenSynced).mockImplementation((state) => Effect.sync(() => synced(state)));
  jest.clearAllMocks();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  mockAuth.isLoaded = true;
  mockAuth.isSignedIn = true;
  mockAuth.userId = 'user_a';
  mockSubscription.isSubscribed = true;
  changeAppState = appStateChanges();
});

afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
});

const lastState = () => synced.mock.calls.at(-1)?.[0];

describe('useSiriToken', () => {
  it('checks the token at mount, on each change of user or subscription, and on return to the foreground', async () => {
    render();
    expect(lastState()).toMatchObject({ isLoaded: true, userId: 'user_a', subscribed: true });
    await expect(lastState()?.getClerkToken()).resolves.toBe('clerk-token');

    changeAppState('background');
    expect(synced).toHaveBeenCalledTimes(1);
    changeAppState('active');
    expect(synced).toHaveBeenCalledTimes(2);

    mockAuth.isSignedIn = false;
    mockAuth.userId = null;
    render();
    expect(synced).toHaveBeenCalledTimes(3);
    expect(lastState()).toMatchObject({ userId: null });
  });

  it('passes only a confirmed subscription, and no user while Clerk loads', () => {
    mockSubscription.isSubscribed = null;
    mockAuth.isLoaded = false;
    render();
    expect(lastState()).toMatchObject({ isLoaded: false, userId: null, subscribed: false });
  });

  it('does nothing off iOS', () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    render();
    changeAppState('active');
    expect(synced).not.toHaveBeenCalled();
  });
});
