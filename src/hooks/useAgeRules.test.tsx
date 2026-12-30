import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';
import React from 'react';
import { AppState } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { useAgeRules } from '@/hooks/useAgeRules';
import { ACCOUNT_AGE_KEY, minorReportBeforeSignOut } from '@/lib/account-age';
import { pushFollowsAge } from '@/lib/age-push';
import { accountAgeGroup, accountAgeGroupRecorded } from '@/lib/api/age-groups-api';
import { AGE_ANSWER_KEY, AGE_RECHECK_AFTER_MS } from '@/lib/age-check';
import { deviceAgeKnown, knownAgeGroup, canShareAnalytics } from '@/lib/known-age';
import { deferred, flushEffects } from '@/test-support/async';
import { dropAndRestoreConnection } from '@/test-support/network';
import { promised } from '@/test-support/promising';
import { forgetKnownAge } from '@/test-support/known-age';

const mockClerk: { isLoaded: boolean; user: { id: string } | null } = { isLoaded: true, user: null };
let mockCachedOwner: string | null = null;
const mockMustAsk = jest.fn();

jest.mock('@clerk/expo', () => ({ useUser: () => mockClerk, useAuth: () => ({ getToken: async () => 'clerk-token' }) }));
jest.mock('@/lib/api/age-groups-api', () => ({ accountAgeGroup: jest.fn(), accountAgeGroupRecorded: jest.fn() }));
jest.mock('@/lib/age-push', () => ({ pushFollowsAge: jest.fn(() => jest.requireActual<typeof import('effect/Effect')>('effect/Effect').void) }));
jest.mock('@/hooks/useAccountObservation', () => ({
  useAccountObservation: (userId: string | null) => ({ ownerId: userId ?? mockCachedOwner, resolved: true, readOnly: false }),
}));
jest.mock('@/lib/age-signal', () => {
  const { suspend, never } = jest.requireActual<typeof import('effect/Effect')>('effect/Effect');
  return { ageMustBeAsked: suspend(() => mockMustAsk() as never), ageAsked: never };
});

function Harness() {
  useAgeRules();
  return null;
}

let tree: ReactTestRenderer | null = null;

async function show(user: { id: string } | null) {
  mockClerk.user = user;
  act(() => {
    if (tree) tree.update(<Harness />);
    else tree = create(<Harness />);
  });
  await flushEffects();
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockCachedOwner = null;
  mockClerk.isLoaded = true;
  await AsyncStorage.clear();
  forgetKnownAge();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockMustAsk.mockReturnValue(Effect.fail(new Error('no store')));
  jest.mocked(accountAgeGroup).mockReturnValue(Effect.succeed('under13'));
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
  jest.restoreAllMocks();
});

it('refreshes a device answer that expired in the background before it can clear a minor', async () => {
  const listening = jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() } as never);
  const now = jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
  await AsyncStorage.setItem(AGE_ANSWER_KEY, JSON.stringify({ group: 'adult', askedAt: Date.now(), declined: false }));
  mockMustAsk.mockReturnValue(Effect.succeed(false));
  jest.mocked(accountAgeGroup).mockReturnValue(Effect.succeed(null));
  await show({ id: 'ana' });
  expect(knownAgeGroup()).toBe('adult');
  now.mockReturnValue(Date.now() + AGE_RECHECK_AFTER_MS);
  jest.mocked(accountAgeGroup).mockReturnValue(Effect.succeed('under13'));
  act(() => {
    for (const [, listener] of listening.mock.calls) listener('active');
  });
  await flushEffects();
  expect(mockMustAsk).toHaveBeenCalledTimes(2);
  expect(accountAgeGroupRecorded).not.toHaveBeenCalled();
  expect(knownAgeGroup()).toBe('under13');
});

it("does not hold the next person to a child's account that signed out, when a failed check runs again", async () => {
  const listening = jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() } as never);
  await show({ id: 'ana' });
  expect(knownAgeGroup()).toBe('under13');
  await show(null);
  expect(knownAgeGroup()).toBeNull();
  act(() => {
    for (const [, listener] of listening.mock.calls) listener('active');
  });
  await flushEffects();
  expect(mockMustAsk).toHaveBeenCalledTimes(2);
  expect(knownAgeGroup()).toBeNull();
});

it('keeps the offline account age without asking Clerk for a token until sign-out is confirmed', async () => {
  mockCachedOwner = 'ana';
  await AsyncStorage.setItem(ACCOUNT_AGE_KEY, JSON.stringify({ lastUserId: 'ana', accounts: { ana: { group: 'under13' } } }));
  await show(null);
  expect(knownAgeGroup()).toBe('under13');
  expect(canShareAnalytics()).toBe(false);
  expect(accountAgeGroup).not.toHaveBeenCalled();
  mockCachedOwner = null;
  await show(null);
  expect(knownAgeGroup()).toBeNull();
});

it('suppresses push for a known child before Clerk loads', async () => {
  mockClerk.isLoaded = false;
  deviceAgeKnown('under13');
  await show(null);
  expect(pushFollowsAge).toHaveBeenCalledWith(null);
});

it('keeps the first child report running when the app returns during sign-out', async () => {
  const listening = jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() } as never);
  const lookup = deferred<null>();
  jest.mocked(accountAgeGroup).mockReturnValue(Effect.promise(() => lookup.promise));
  jest.mocked(accountAgeGroupRecorded).mockReturnValue(Effect.succeed('under13'));
  deviceAgeKnown('under13');
  await show({ id: 'ana' });
  const signedOut = jest.fn();
  const leaving = promised(minorReportBeforeSignOut).then(signedOut);
  act(() => {
    for (const [, listener] of listening.mock.calls) listener('active');
  });
  await flushEffects();
  expect(signedOut).not.toHaveBeenCalled();
  expect(accountAgeGroup).toHaveBeenCalledTimes(1);
  lookup.resolve(null);
  await leaving;
  expect(accountAgeGroupRecorded).toHaveBeenCalledWith('clerk-token', 'under13');
  expect(signedOut).toHaveBeenCalledTimes(1);
});

it('uses a reconnect during a pending report to retry a failure before signing out', async () => {
  const first = deferred<null>();
  const retry = deferred<null>();
  jest.mocked(accountAgeGroup)
    .mockReturnValueOnce(Effect.promise(() => first.promise))
    .mockReturnValueOnce(Effect.promise(() => retry.promise));
  jest.mocked(accountAgeGroupRecorded).mockReturnValue(Effect.succeed('under13'));
  deviceAgeKnown('under13');
  await show({ id: 'ana' });
  const signedOut = jest.fn();
  const leaving = promised(minorReportBeforeSignOut).then(signedOut);
  dropAndRestoreConnection();
  first.reject(new Error('offline'));
  await flushEffects();
  expect(accountAgeGroup).toHaveBeenCalledTimes(2);
  expect(signedOut).not.toHaveBeenCalled();
  retry.resolve(null);
  await leaving;
  expect(accountAgeGroupRecorded).toHaveBeenCalledWith('clerk-token', 'under13');
  expect(signedOut).toHaveBeenCalledTimes(1);
});
