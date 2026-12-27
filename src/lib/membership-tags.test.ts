import { OneSignal } from 'react-native-onesignal';
import Purchases from 'react-native-purchases';

import { membershipTagged } from '@/lib/membership-tags';
import { promising } from '@/test-support/promising';

jest.mock('react-native-purchases', () => ({ __esModule: true, default: { getAppUserID: jest.fn() } }));
jest.mock('react-native-onesignal', () => ({ OneSignal: { User: { getExternalId: jest.fn(), addTags: jest.fn() } } }));

const tagMembership = promising(membershipTagged);
const addTags = jest.mocked(OneSignal.User.addTags);
const signedInAs = (oneSignalUser: string | null, storeUser: string) => {
  jest.mocked(OneSignal.User.getExternalId).mockResolvedValue(oneSignalUser);
  jest.mocked(Purchases.getAppUserID).mockResolvedValue(storeUser);
};

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  signedInAs('user_a', 'user_a');
});

it.each([
  ['free', 'false'],
  ['quarterly', 'true'],
  ['lifetime', 'true'],
] as const)('tags a user on the %s plan', async (plan, isPaid) => {
  await tagMembership(plan);
  expect(addTags.mock.calls).toEqual([[{ is_paid_member: isPaid, membership_type: plan }]]);
});

it.each([
  ['OneSignal and the store have different users', 'user_a', 'user_b'],
  ['neither names a user', '', ''],
])('tags nobody while %s', async (_case, oneSignalUser, storeUser) => {
  signedInAs(oneSignalUser, storeUser);
  await tagMembership('quarterly');
  expect(addTags).not.toHaveBeenCalled();
});

const down = new Error('OneSignal is down');
it.each([
  ['a user it cannot read', () => jest.mocked(OneSignal.User.getExternalId).mockRejectedValue(down)],
  ['tags OneSignal refuses', () => addTags.mockImplementation(() => { throw down; })],
])('warns about %s, and goes on', async (_case, breakIt) => {
  breakIt();
  await expect(tagMembership('quarterly')).resolves.toBeUndefined();
  expect(console.warn).toHaveBeenCalledWith('Failed to sync OneSignal membership tags:', down);
});
