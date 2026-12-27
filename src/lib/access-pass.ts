import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import * as SecureStore from 'expo-secure-store';

import { serverEntitlementRefreshed, subscriberPass } from '@/lib/api/entitlement-api';
import { isPassRefusal, MeetCalApiError, MeetCalApiTimeoutError } from '@/lib/api/meetcal-api';
import { accessPassGeneration, type AccessPass, type HeldPassStore } from '@/lib/api/premium-queries';
import { storage } from '@/lib/device-storage';
import { attempting, promised } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';
import { SubscriptionUnchecked } from '@/lib/subscription-unchecked';

const passForSubscriber = Effect.fnUntraced(function* (token: string, isSameAccount: () => boolean) {
  const first = yield* Effect.result(subscriberPass(token));
  if (Result.isSuccess(first)) return first.success;
  if (!(first.failure instanceof MeetCalApiError) || first.failure.status !== 403) return yield* Effect.fail(first.failure);
  if (!isSameAccount()) return null;

  const { active } = yield* serverEntitlementRefreshed(token).pipe(
    Effect.mapError((error) => error instanceof MeetCalApiTimeoutError ? new SubscriptionUnchecked() : error),
  );
  return active && isSameAccount() ? yield* subscriberPass(token) : null;
});

const passLoaded = Effect.fnUntraced(function* (getToken: () => Promise<string | null>) {
  const generation = accessPassGeneration();
  const isSameAccount = () => generation === accessPassGeneration();
  const token = yield* attempting(getToken);
  if (!token || !isSameAccount()) return null;
  return yield* passForSubscriber(token, isSameAccount).pipe(
    Effect.catchIf(isPassRefusal, () => Effect.succeed(null)),
    Effect.mapError((error) => error instanceof MeetCalApiError ? new SubscriptionUnchecked() : error),
  );
});

export const loadAccessPass = (getToken: () => Promise<string | null>) => promised(passLoaded(getToken));

export const ACCESS_PASS_STORAGE_KEY = 'meetcal_access_pass_v1';

export function parseStoredAccessPass(raw: string | null, owner: string): AccessPass | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const record = parsed;
  if (record.owner !== owner) return null;
  if (typeof record.pass !== 'string' || record.pass.length === 0) return null;
  if (typeof record.rotatesAt !== 'number' || !Number.isFinite(record.rotatesAt)) return null;
  return { pass: record.pass, rotatesAt: record.rotatesAt };
}

export function storedAccessPassFor(owner: string): HeldPassStore {
  return {
    read: () =>
      promised(storage(() => SecureStore.getItemAsync(ACCESS_PASS_STORAGE_KEY)).pipe(Effect.map((raw) => parseStoredAccessPass(raw, owner)))),
    write: ({ pass, rotatesAt }) =>
      promised(storage(() => SecureStore.setItemAsync(ACCESS_PASS_STORAGE_KEY, JSON.stringify({ owner, pass, rotatesAt })))),
    forget: forgetStoredAccessPass,
  };
}

export const forgetStoredAccessPass = () => promised(storage(() => SecureStore.deleteItemAsync(ACCESS_PASS_STORAGE_KEY)));
