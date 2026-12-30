import AsyncStorage from '@react-native-async-storage/async-storage';
import { OneSignal } from 'react-native-onesignal';

import { PUSH_OFF_FOR_AGE_KEY, pushFollowsAge } from '@/lib/age-push';
import { accountAgeKnown, deviceAgeKnown, deviceAgeSettled } from '@/lib/known-age';
import { forgetKnownAge } from '@/test-support/known-age';
import { promised } from '@/test-support/promising';

jest.mock('react-native-onesignal', () => ({
  OneSignal: { InAppMessages: { setPaused: jest.fn() }, User: { pushSubscription: { optIn: jest.fn(), optOut: jest.fn() } } },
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
  await promised(pushFollowsAge);
  expect(optIn).not.toHaveBeenCalled();
  expect(optOut).not.toHaveBeenCalled();
});

it('turns push and in-app messages off for a child under 13, and back on once they are older', async () => {
  deviceAgeKnown('under13');
  await promised(pushFollowsAge);
  expect(optOut).toHaveBeenCalledTimes(1);
  expect(OneSignal.InAppMessages.setPaused).toHaveBeenLastCalledWith(true);
  deviceAgeKnown('13to17');
  await promised(pushFollowsAge);
  await promised(pushFollowsAge);
  expect(optIn).toHaveBeenCalledTimes(1);
  expect(OneSignal.InAppMessages.setPaused).toHaveBeenLastCalledWith(false);
  expect(await AsyncStorage.getItem(PUSH_OFF_FOR_AGE_KEY)).toBeNull();
});

it("follows the device, not the account that is signed in on it", async () => {
  deviceAgeKnown('adult');
  accountAgeKnown('ana', 'under13');
  await promised(pushFollowsAge);
  expect(optOut).not.toHaveBeenCalled();
});
