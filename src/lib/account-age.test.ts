import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';

import { ACCOUNT_AGE_KEY, accountAgeSynced, lastAccountAgeLoaded, minorReportBeforeSignOut, reportDue } from '@/lib/account-age';
import { accountAgeGroup, accountAgeGroupRecorded } from '@/lib/api/age-groups-api';
import { deviceAgeKnown, deviceAgeSettled, isKnownMinor, knownAgeGroup, signedInAccountIs } from '@/lib/known-age';
import { deferred, flushPromises } from '@/test-support/async';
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
  [null, null, null, null],
  [null, '13to17', '13to17', null],
  ['adult', null, null, null],
  ['adult', '13to17', null, 'adult'],
  ['adult', 'under13', 'adult', 'adult'],
  ['13to17', null, null, '13to17'],
  ['13to17', '13to17', null, null],
  ['13to17', null, '13to17', null],
  ['13to17', 'under13', 'under13', '13to17'],
] as const)('a device that says %s, for an account that is %s and was told %s before, reports %s', (device, group, reported, due) => {
  expect(reportDue(device, { group, reported })).toBe(due);
});

it('reports a minor once, and does not report again what support has cleared', async () => {
  deviceAgeKnown('13to17');
  await sync();
  server.group = null;
  await sync();
  await sync('bo');
  server.group = null;
  await sync();
  expect(jest.mocked(accountAgeGroupRecorded).mock.calls).toEqual([
    ['clerk-token', '13to17'],
    ['clerk-token', '13to17'],
  ]);
  expect(server.group).toBeNull();
});

it('follows the account where the device has no answer of its own', async () => {
  server.group = 'under13';
  await sync();
  expect(knownAgeGroup()).toBe('under13');
  expect(accountAgeGroupRecorded).not.toHaveBeenCalled();
});

it("gives a parent's account back once their own phone says adult, after a child's tablet marked it", async () => {
  deviceAgeKnown('adult');
  await sync();
  server.group = 'under13';
  await sync();
  expect(knownAgeGroup()).toBe('adult');
  expect(server.group).toBeNull();
});

it('lifts the account on a new phone after the eighteenth birthday', async () => {
  server.group = '13to17';
  deviceAgeKnown('adult');
  await sync();
  expect(server.group).toBeNull();
  expect(isKnownMinor()).toBe(false);
});

it('knows the last account from the start of the next launch, before anyone is asked', async () => {
  server.group = '13to17';
  await sync();
  await jest.isolateModulesAsync(async () => {
    const age = jest.requireActual<typeof import('@/lib/known-age')>('@/lib/known-age');
    const launched = jest.requireActual<typeof import('@/lib/account-age')>('@/lib/account-age');
    await promised(launched.lastAccountAgeLoaded);
    expect(age.knownAgeGroup()).toBe('13to17');
    age.signedInAccountIs('bo');
    expect(age.knownAgeGroup()).toBeNull();
  });
});

it('does not bring the last account back once the app knows who is signed in', async () => {
  server.group = 'under13';
  await sync();
  signedInAccountIs(null);
  await promised(lastAccountAgeLoaded);
  expect(knownAgeGroup()).toBeNull();
});

it('reports nothing and keeps what is stored when it cannot read what was reported before', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  deviceAgeKnown('under13');
  await sync();
  const before = await AsyncStorage.getItem(ACCOUNT_AGE_KEY);
  server.group = null;
  jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error('disk'));
  await sync();
  expect(accountAgeGroupRecorded).toHaveBeenCalledTimes(1);
  expect(await AsyncStorage.getItem(ACCOUNT_AGE_KEY)).toBe(before);
});

it('starts over from a stored record it cannot parse', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  await AsyncStorage.setItem(ACCOUNT_AGE_KEY, '{');
  deviceAgeKnown('13to17');
  await sync();
  expect(server.group).toBe('13to17');
});

it('remembers what it reported while the device has no answer', async () => {
  deviceAgeKnown('13to17');
  await sync();
  server.group = null;
  deviceAgeKnown(null);
  await sync();
  deviceAgeKnown('13to17');
  await sync();
  expect(accountAgeGroupRecorded).toHaveBeenCalledTimes(1);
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

it('keeps the confirmed restriction when caching it fails and the next refresh is offline', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  await sync();
  server.group = 'under13';
  jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('disk'));
  await sync();
  jest.mocked(accountAgeGroup).mockReturnValue(Effect.die(new Error('offline')));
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
  expect(JSON.parse((await AsyncStorage.getItem(ACCOUNT_AGE_KEY)) ?? '')).toMatchObject({ lastUserId: 'bo', accounts: { ana: { group: 'under13' }, bo: { group: null } } });
});

it('lets a pending child report finish before signing out', async () => {
  deviceAgeKnown('under13');
  const lookup = deferred<null>();
  jest.mocked(accountAgeGroup).mockReturnValueOnce(Effect.promise(() => lookup.promise));
  const syncing = sync();
  await flushPromises();
  const signedOut = jest.fn();
  const leaving = promised(minorReportBeforeSignOut).then(signedOut);
  await flushPromises();
  expect(signedOut).not.toHaveBeenCalled();
  lookup.resolve(null);
  await Promise.all([syncing, leaving]);
  expect(accountAgeGroupRecorded).toHaveBeenCalledWith('clerk-token', 'under13');
  expect(signedOut).toHaveBeenCalledTimes(1);
});
