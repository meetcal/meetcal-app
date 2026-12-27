import * as Effect from 'effect/Effect';
import { deferred } from '@/test-support/async';
import { subscriberPass, serverEntitlementRefreshed } from '@/lib/api/entitlement-api';
import { MeetCalApiError, MeetCalApiTimeoutError, reading } from '@/lib/api/meetcal-api';
import { SubscriptionUnchecked } from '@/lib/subscription-unchecked';
import * as SecureStore from 'expo-secure-store';

import { ACCESS_PASS_STORAGE_KEY, parseStoredAccessPass } from './access-pass';
import { setAccessPassSource, loadAccessPass, storedAccessPassFor } from '@/test-support/promised-pass';

jest.mock('@/lib/api/entitlement-api', () => ({
  subscriberPass: jest.fn(),
  serverEntitlementRefreshed: jest.fn(),
}));

const PASS = { pass: 'p1', rotatesAt: 1 };
const refused = () => new MeetCalApiError('access pass failed with 403', 403, '');

beforeEach(() => jest.resetAllMocks());

describe('loadAccessPass', () => {
  it('gets the pass with the Clerk token', async () => {
    jest.mocked(subscriberPass).mockReturnValueOnce(Effect.succeed(PASS));
    await expect(loadAccessPass(async () => 'token')).resolves.toEqual(PASS);
    expect(subscriberPass).toHaveBeenCalledWith('token');
    expect(serverEntitlementRefreshed).not.toHaveBeenCalled();
  });

  it('has none without a token', async () => {
    await expect(loadAccessPass(async () => null)).resolves.toBeNull();
    expect(subscriberPass).not.toHaveBeenCalled();
  });

  it('asks the server to check RevenueCat when it knows of no subscription, then asks once more', async () => {
    jest.mocked(subscriberPass).mockReturnValueOnce(Effect.fail(refused())).mockReturnValueOnce(Effect.succeed(PASS));
    jest.mocked(serverEntitlementRefreshed).mockReturnValueOnce(Effect.succeed({ active: true }));
    await expect(loadAccessPass(async () => 'token')).resolves.toEqual(PASS);
    expect(subscriberPass).toHaveBeenCalledTimes(2);
  });

  it('does not refresh an account replaced before the first refusal arrives', async () => {
    const started = deferred();
    const finish = deferred();
    jest.mocked(serverEntitlementRefreshed).mockReturnValue(Effect.succeed({ active: true }));
    setAccessPassSource(async () => PASS);
    jest.mocked(subscriberPass).mockReturnValueOnce(
      Effect.promise(() => {
        started.resolve();
        return finish.promise;
      }).pipe(Effect.andThen(Effect.fail(refused()))),
    );
    const pending = loadAccessPass(async () => 'token');
    await started.promise;
    setAccessPassSource(null);
    finish.resolve();
    await expect(pending).resolves.toBeNull();
    expect(serverEntitlementRefreshed).not.toHaveBeenCalled();
  });

  it('does not request a second pass for an account replaced during the refresh', async () => {
    const refresh = deferred<{ active: boolean }>();
    const started = deferred();
    setAccessPassSource(async () => PASS);
    jest.mocked(subscriberPass).mockReturnValueOnce(Effect.fail(refused()));
    jest.mocked(serverEntitlementRefreshed).mockReturnValueOnce(Effect.promise(() => {
      started.resolve();
      return refresh.promise;
    }));
    const pending = loadAccessPass(async () => 'token');
    await started.promise;
    setAccessPassSource(null);
    refresh.resolve({ active: true });
    await expect(pending).resolves.toBeNull();
    expect(subscriberPass).toHaveBeenCalledTimes(1);
  });

  it('passes through a Clerk failure even when the error looks like a refusal', async () => {
    const error = refused();
    await expect(loadAccessPass(async () => { throw error; })).rejects.toBe(error);
    expect(subscriberPass).not.toHaveBeenCalled();
  });

  it('has none when RevenueCat finds no subscription either', async () => {
    jest.mocked(subscriberPass).mockReturnValueOnce(Effect.fail(refused()));
    jest.mocked(serverEntitlementRefreshed).mockReturnValueOnce(Effect.succeed({ active: false }));
    await expect(loadAccessPass(async () => 'token')).resolves.toBeNull();
    expect(subscriberPass).toHaveBeenCalledTimes(1);
  });

  it('has none when the server does not accept the token', async () => {
    jest.mocked(subscriberPass).mockReturnValueOnce(Effect.fail(new MeetCalApiError('access pass failed with 401', 401, '')));
    await expect(loadAccessPass(async () => 'token')).resolves.toBeNull();
  });

  it('has none when the server still refuses after the check', async () => {
    jest.mocked(subscriberPass).mockReturnValueOnce(Effect.fail(refused())).mockReturnValueOnce(Effect.fail(refused()));
    jest.mocked(serverEntitlementRefreshed).mockReturnValueOnce(Effect.succeed({ active: true }));
    await expect(loadAccessPass(async () => 'token')).resolves.toBeNull();
  });

  it.each([500, 503])('says the subscription could not be checked when the server answers %s', async (status) => {
    jest.mocked(subscriberPass).mockReturnValueOnce(Effect.fail(refused()));
    jest.mocked(serverEntitlementRefreshed).mockReturnValueOnce(Effect.fail(new MeetCalApiError(`entitlement failed with ${status}`, status, '')));
    await expect(loadAccessPass(async () => 'token')).rejects.toBeInstanceOf(SubscriptionUnchecked);
  });

  it('says the subscription could not be checked when the server is still checking after the wait', async () => {
    jest.mocked(subscriberPass).mockReturnValueOnce(Effect.fail(refused()));
    jest.mocked(serverEntitlementRefreshed).mockReturnValueOnce(Effect.fail(new MeetCalApiTimeoutError('POST', '/users/me/entitlement', 7000)));
    await expect(loadAccessPass(async () => 'token')).rejects.toBeInstanceOf(SubscriptionUnchecked);
  });

  it('passes on a request that got no answer', async () => {
    jest.mocked(subscriberPass).mockReturnValueOnce(reading(() => { throw new Error('offline'); }));
    await expect(loadAccessPass(async () => 'token')).rejects.toThrow('offline');
    expect(serverEntitlementRefreshed).not.toHaveBeenCalled();
  });
});

describe('the stored pass', () => {
  const stored = (value: unknown) => JSON.stringify(value);

  it('reads a pass stored for the same user', () => {
    expect(parseStoredAccessPass(stored({ owner: 'user_a', pass: 'p', rotatesAt: 5 }), 'user_a')).toEqual({ pass: 'p', rotatesAt: 5 });
  });

  it.each([
    ['not JSON', '{'],
    ['a stored null', 'null'],
    ['another user', stored({ owner: 'user_b', pass: 'p', rotatesAt: 5 })],
    ['an empty pass', stored({ owner: 'user_a', pass: '', rotatesAt: 5 })],
    ['no rotation time', stored({ owner: 'user_a', pass: 'p' })],
    ['a rotation time that is not a number', stored({ owner: 'user_a', pass: 'p', rotatesAt: 'soon' })],
  ])('reads %s as no pass', (_label, raw) => {
    expect(parseStoredAccessPass(raw, 'user_a')).toBeNull();
  });

  it('writes, reads back and forgets the pass in SecureStore', async () => {
    const values = new Map<string, string>();
    jest.spyOn(SecureStore, 'setItemAsync').mockImplementation(async (key, value) => {
      values.set(key, value);
    });
    jest.spyOn(SecureStore, 'getItemAsync').mockImplementation(async (key) => values.get(key) ?? null);
    jest.spyOn(SecureStore, 'deleteItemAsync').mockImplementation(async (key) => {
      values.delete(key);
    });
    const store = storedAccessPassFor('user_a');
    await store.write({ pass: 'p', rotatesAt: 9 });
    expect(values.has(ACCESS_PASS_STORAGE_KEY)).toBe(true);
    await expect(store.read()).resolves.toEqual({ pass: 'p', rotatesAt: 9 });
    await expect(storedAccessPassFor('user_b').read()).resolves.toBeNull();
    await store.forget();
    await expect(store.read()).resolves.toBeNull();
  });
});
