import * as SecureStore from 'expo-secure-store';

import { isRecord } from '@/lib/is-record';
import { fetchAccessPass, refreshServerEntitlement } from '@/lib/api/entitlement-api';
import { MeetCalApiError, MeetCalApiTimeoutError } from '@/lib/api/meetcal-api';
import { accessPassGeneration, type AccessPass, type HeldPassStore } from '@/lib/api/premium-queries';
import { SubscriptionUnchecked } from '@/lib/subscription-unchecked';

export async function loadAccessPass(getToken: () => Promise<string | null>): Promise<AccessPass | null> {
  const generation = accessPassGeneration();
  const isSameAccount = () => generation === accessPassGeneration();
  const token = await getToken();
  if (!token || !isSameAccount()) return null;
  try {
    return await passForSubscriber(token, isSameAccount);
  } catch (error) {
    if (!(error instanceof MeetCalApiError)) throw error;
    if (error.status === 401 || error.status === 403) return null;
    throw new SubscriptionUnchecked();
  }
}

async function passForSubscriber(token: string, isSameAccount: () => boolean): Promise<AccessPass | null> {
  try {
    return await fetchAccessPass(token);
  } catch (error) {
    if (!(error instanceof MeetCalApiError) || error.status !== 403) throw error;
  }
  const { active } = await refreshServerEntitlement(token).catch((error: unknown) => {
    throw error instanceof MeetCalApiTimeoutError ? new SubscriptionUnchecked() : error;
  });
  return active && isSameAccount() ? await fetchAccessPass(token) : null;
}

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
    read: async () => parseStoredAccessPass(await SecureStore.getItemAsync(ACCESS_PASS_STORAGE_KEY), owner),
    write: (pass) =>
      SecureStore.setItemAsync(
        ACCESS_PASS_STORAGE_KEY,
        JSON.stringify({ owner, pass: pass.pass, rotatesAt: pass.rotatesAt }),
      ),
    forget: forgetStoredAccessPass,
  };
}

export function forgetStoredAccessPass(): Promise<void> {
  return SecureStore.deleteItemAsync(ACCESS_PASS_STORAGE_KEY);
}
