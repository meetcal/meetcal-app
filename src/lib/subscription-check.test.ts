import * as Effect from 'effect/Effect';
import Purchases from 'react-native-purchases';

import type { StoreEntitlement } from '@/lib/store-entitlement';
import { purchasesRestored, subscriptionChecked } from '@/lib/subscription-check';
import { UNKNOWN_SUBSCRIPTION, type SubscriptionStatus } from '@/lib/subscription-status';
import { setConnected } from '@/test-support/network';
import { promising } from '@/test-support/promising';

jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn() }));
jest.mock('react-native-purchases', () => ({
  __esModule: true,
  default: {
    getAppUserID: jest.fn(),
    getCustomerInfo: jest.fn(),
    restorePurchases: jest.fn(),
    isAnonymous: jest.fn(),
    logIn: jest.fn(),
    logOut: jest.fn(),
  },
}));
let mockSimulated: boolean | null = null;
jest.mock('@/config/development', () => ({
  getSimulatedSubscriptionStatus: () => mockSimulated,
  isOfflineModeSimulated: () => false,
}));

const store = jest.mocked(Purchases);
const infoFor = (productIdentifier: string | null) =>
  ({ entitlements: { active: productIdentifier ? { Subscriptions: { productIdentifier } } : {} } }) as never;

let published: (StoreEntitlement | SubscriptionStatus)[];
const answers = {
  publishEntitlement: (entitlement: StoreEntitlement) => Effect.sync(() => void published.push(entitlement)),
  publish: (status: SubscriptionStatus) => void published.push(status),
};
const firstCheck = { ...answers, account: 'user_a', isCurrent: () => true, confirmed: null, shownMeanwhile: null };
const check = promising(subscriptionChecked);
const restore = () => promising(purchasesRestored)({ ...answers, currentAccount: () => 'user_a' });

const quarterly = { plan: 'quarterly', confirmation: { appUserId: 'user_a', isSubscribed: true } };
const free = { plan: 'free', confirmation: { appUserId: 'user_a', isSubscribed: false } };
const down = new Error('store down');

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  published = [];
  mockSimulated = null;
  setConnected(true);
  store.getAppUserID.mockResolvedValue('user_a');
  store.getCustomerInfo.mockResolvedValue(infoFor('meetcal_quarterly'));
});

describe('a check', () => {
  it("publishes the store's answer for the signed-in account without signing it in again", async () => {
    await check(firstCheck);
    expect(published).toEqual([quarterly]);
    expect(store.logIn).not.toHaveBeenCalled();
  });

  it('asks the store nothing once a newer check has started', async () => {
    await check({ ...firstCheck, isCurrent: () => false });
    expect(store.getCustomerInfo).not.toHaveBeenCalled();
    expect(published).toEqual([]);
  });

  it('says nothing about a failure a newer check has overtaken', async () => {
    let isCurrent = true;
    store.getCustomerInfo.mockImplementation(async () => {
      isCurrent = false;
      throw down;
    });
    await check({ ...firstCheck, isCurrent: () => isCurrent });
    expect(published).toEqual([]);
    expect(console.error).not.toHaveBeenCalled();
  });

  it.each([
    ['fails', () => store.getCustomerInfo.mockRejectedValue(down), down],
    ['answers with nothing', () => store.getCustomerInfo.mockResolvedValue(null as never), expect.any(TypeError)],
  ])('reports a store that %s, and falls back to the stored plan', async (_case, breakIt, reported) => {
    breakIt();
    await check(firstCheck);
    expect(published).toEqual([UNKNOWN_SUBSCRIPTION]);
    expect(console.error).toHaveBeenCalledWith('Failed to check subscription status:', reported);
  });

  it.each([
    ['stays on another user', 'user_b'],
    ['cannot name its user', ''],
  ])('publishes no plan while the store %s', async (_case, storeUser) => {
    store.getAppUserID.mockResolvedValue(storeUser);
    store.logIn.mockResolvedValue({ customerInfo: infoFor(null), created: false });
    await check(firstCheck);
    expect(published).toEqual([UNKNOWN_SUBSCRIPTION]);
    const reported = jest.mocked(console.error).mock.calls[0]?.[1] as Error;
    expect(reported.message).toBe('Could not confirm the RevenueCat user during the subscription check');
  });

  it('does not sign the store out for a check that is no longer the newest', async () => {
    let isCurrent = true;
    store.isAnonymous.mockImplementation(async () => {
      isCurrent = false;
      return false;
    });
    await check({ ...firstCheck, account: null, isCurrent: () => isCurrent });
    expect(store.logOut).not.toHaveBeenCalled();
  });

  it('keeps showing free, and nothing else, while a store that said so fails', async () => {
    store.getCustomerInfo.mockRejectedValue(down);
    const shownMeanwhile: SubscriptionStatus = { kind: 'known', isSubscribed: false, plan: 'free', stale: false };
    await check({ ...firstCheck, shownMeanwhile, confirmed: free.confirmation });
    await check({ ...firstCheck, shownMeanwhile, confirmed: quarterly.confirmation });
    expect(published).toEqual([shownMeanwhile, UNKNOWN_SUBSCRIPTION]);
  });

  it('answers with the simulated plan, even offline', async () => {
    mockSimulated = true;
    setConnected(false);
    await check(firstCheck);
    expect(published).toEqual([
      { plan: 'quarterly', confirmation: { appUserId: null, isSubscribed: true, simulated: true } },
    ]);
  });
});

describe('a restore', () => {
  it.each([
    ['a subscription', 'meetcal_quarterly', quarterly, true],
    ['nothing', null, free, false],
  ])('that finds %s says so', async (_case, product, entitlement, isSubscribed) => {
    store.restorePurchases.mockResolvedValue(infoFor(product));
    await expect(restore()).resolves.toBe(isSubscribed);
    expect(published).toEqual([entitlement]);
  });

  it('belongs to nobody while the store cannot name its user', async () => {
    store.getAppUserID.mockRejectedValue(down);
    store.restorePurchases.mockResolvedValue(infoFor('meetcal_quarterly'));
    await expect(restore()).resolves.toBe(false);
    expect(published).toEqual([UNKNOWN_SUBSCRIPTION]);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('reports a store that refuses, and falls back to the stored plan', async () => {
    store.restorePurchases.mockRejectedValue(down);
    await expect(restore()).resolves.toBe(false);
    expect(published).toEqual([UNKNOWN_SUBSCRIPTION]);
    expect(console.error).toHaveBeenCalledWith('Failed to restore purchases:', down);
  });
});
