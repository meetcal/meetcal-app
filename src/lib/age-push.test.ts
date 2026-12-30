import AsyncStorage from '@react-native-async-storage/async-storage';
import { OneSignal } from 'react-native-onesignal';

import { PUSH_OFF_FOR_AGE_KEY, pushFollowsAge } from '@/lib/age-push';
import { accountAgeConfirmed, deviceAgeKnown, deviceAgeSettled } from '@/lib/known-age';
import { forgetKnownAge } from '@/test-support/known-age';
import { flushPromises } from '@/test-support/async';
import { promised } from '@/test-support/promising';

jest.mock('react-native-onesignal', () => ({
  OneSignal: { InAppMessages: { setPaused: jest.fn() }, User: { pushSubscription: { getOptedInAsync: jest.fn(async () => true), optIn: jest.fn(), optOut: jest.fn() } } },
}));

const { optIn, optOut } = OneSignal.User.pushSubscription;

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  forgetKnownAge();
  deviceAgeSettled();
});

it.each([null, 'adult', '13to17'] as const)('leaves push alone on a device that says %s', async (group) => {
  deviceAgeKnown(group);
  await promised(pushFollowsAge(null));
  expect(optIn).not.toHaveBeenCalled();
  expect(optOut).not.toHaveBeenCalled();
});

it('turns push and in-app messages off for a child under 13, and back on once they are older', async () => {
  deviceAgeKnown('under13');
  await promised(pushFollowsAge(null));
  expect(optOut).toHaveBeenCalledTimes(1);
  expect(OneSignal.InAppMessages.setPaused).toHaveBeenLastCalledWith(true);
  deviceAgeKnown('13to17');
  await promised(pushFollowsAge(null));
  await promised(pushFollowsAge(null));
  expect(optIn).toHaveBeenCalledTimes(1);
  expect(OneSignal.InAppMessages.setPaused).toHaveBeenLastCalledWith(false);
  expect(await AsyncStorage.getItem(PUSH_OFF_FOR_AGE_KEY)).toBeNull();
});

it('keeps an existing push opt-out through repeated checks and an adult clearance', async () => {
  jest.mocked(OneSignal.User.pushSubscription.getOptedInAsync).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
  deviceAgeKnown('under13');
  await promised(pushFollowsAge(null));
  await promised(pushFollowsAge(null));
  deviceAgeKnown('adult');
  await promised(pushFollowsAge(null));
  expect(OneSignal.InAppMessages.setPaused).toHaveBeenLastCalledWith(false);
  expect(optIn).not.toHaveBeenCalled();
});

it('turns push off for an account another device said is under 13', async () => {
  accountAgeConfirmed('ana', 'under13');
  await promised(pushFollowsAge('ana'));
  expect(optOut).toHaveBeenCalledTimes(1);
});

it('does not turn push back on while the account is still loading', async () => {
  await AsyncStorage.setItem(PUSH_OFF_FOR_AGE_KEY, 'true');
  const following = promised(pushFollowsAge('ana'));
  await flushPromises();
  expect(optIn).not.toHaveBeenCalled();
  accountAgeConfirmed('ana', 'under13');
  await following;
  expect(optIn).not.toHaveBeenCalled();
  expect(optOut).toHaveBeenCalledTimes(1);
});
