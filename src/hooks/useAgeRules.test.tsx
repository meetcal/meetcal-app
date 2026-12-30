import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';
import React from 'react';
import { AppState } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { useAgeRules } from '@/hooks/useAgeRules';
import { accountAgeGroup } from '@/lib/api/age-groups-api';
import { knownAgeGroup } from '@/lib/known-age';
import { flushEffects } from '@/test-support/async';
import { forgetKnownAge } from '@/test-support/known-age';

const mockClerk: { isLoaded: boolean; user: { id: string } | null } = { isLoaded: true, user: null };
const mockMustAsk = jest.fn();

jest.mock('@clerk/expo', () => ({ useUser: () => mockClerk, useAuth: () => ({ getToken: async () => 'clerk-token' }) }));
jest.mock('@/lib/api/age-groups-api', () => ({ accountAgeGroup: jest.fn(), accountAgeGroupRecorded: jest.fn() }));
jest.mock('@/lib/age-push', () => ({ pushFollowsAge: () => jest.requireActual<typeof import('effect/Effect')>('effect/Effect').void }));
jest.mock('@/hooks/useRetryOnReconnect', () => ({ useRetryOnReconnect: jest.fn() }));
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
