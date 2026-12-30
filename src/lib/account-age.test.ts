import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';

import { ACCOUNT_AGE_KEY, accountAgeSynced, reportDue } from '@/lib/account-age';
import { accountAgeGroup, accountAgeGroupRecorded } from '@/lib/api/age-groups-api';
import { deviceAgeKnown, deviceAgeSettled, isKnownMinor, knownAgeGroup, signedInAccountIs } from '@/lib/known-age';
import { forgetKnownAge } from '@/test-support/known-age';
import type { MinorAgeGroup } from '@/lib/age-group';
import { promised } from '@/test-support/promising';

jest.mock('@/lib/api/age-groups-api', () => ({ accountAgeGroup: jest.fn(), accountAgeGroupRecorded: jest.fn() }));

const server: { group: MinorAgeGroup | null } = { group: null };
const sync = (userId = 'ana') => promised(accountAgeSynced({ userId, getToken: async () => 'clerk-token' }));

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  forgetKnownAge();
  deviceAgeSettled();
  server.group = null;
  jest.mocked(accountAgeGroup).mockImplementation(() => Effect.sync(() => server.group));
  jest.mocked(accountAgeGroupRecorded).mockImplementation((_token, group) =>
    Effect.sync(() => {
      server.group = group === 'adult' ? null : group;
      return server.group;
    }),
  );
});
afterEach(() => jest.restoreAllMocks());

it.each([
  [null, null, null],
  [null, '13to17', null],
  ['adult', null, null],
  ['adult', '13to17', 'adult'],
  ['13to17', null, '13to17'],
  ['13to17', '13to17', null],
  ['13to17', 'under13', '13to17'],
] as const)('a device that says %s and last reported %s reports %s', (device, reported, due) => {
  expect(reportDue(device, reported)).toBe(due);
});

it('reports a minor once, then only reads', async () => {
  deviceAgeKnown('13to17');
  await sync();
  await sync();
  expect(jest.mocked(accountAgeGroupRecorded).mock.calls).toEqual([['clerk-token', '13to17']]);
  expect(accountAgeGroup).toHaveBeenCalledTimes(1);
});

it("follows what another device said, and an adult's device does not undo it", async () => {
  server.group = 'under13';
  deviceAgeKnown('adult');
  await sync();
  expect(knownAgeGroup()).toBe('under13');
  expect(accountAgeGroupRecorded).not.toHaveBeenCalled();
});

it('clears the account once the device that reported a minor says adult', async () => {
  deviceAgeKnown('13to17');
  await sync();
  deviceAgeKnown('adult');
  await sync();
  expect(server.group).toBeNull();
  expect(isKnownMinor()).toBe(false);
  await sync();
  expect(accountAgeGroupRecorded).toHaveBeenCalledTimes(2);
});

it('keeps the last known group without a connection, on the next launch too', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  server.group = 'under13';
  await sync();
  forgetKnownAge();
  deviceAgeSettled();
  jest.mocked(accountAgeGroup).mockReturnValue(Effect.fail(new Error('offline')) as never);
  await sync();
  expect(knownAgeGroup()).toBe('under13');
});

it('never carries one account into the next', async () => {
  server.group = 'under13';
  await sync('ana');
  signedInAccountIs('bo');
  expect(knownAgeGroup()).toBeNull();
  server.group = null;
  await sync('bo');
  expect(knownAgeGroup()).toBeNull();
  expect(JSON.parse((await AsyncStorage.getItem(ACCOUNT_AGE_KEY)) ?? '')).toMatchObject({ userId: 'bo', group: null });
});
