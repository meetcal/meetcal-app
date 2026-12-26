import * as SecureStore from 'expo-secure-store';

import { devWarn } from '@/lib/logger';

const confirmed = new Map<string, string>();
const createdHere = new Map<string, string>();

const ON_THIS_PHONE_ONLY: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

const installKey = (userId: string) => `saved_sessions_install_${userId.replace(/[^\w.-]/g, '_')}`;

export function noteCreatedInstall(userId: string, device: string): void {
  createdHere.set(userId, device);
}

async function matchesStored(userId: string, device: string): Promise<boolean> {
  const matches = (await SecureStore.getItemAsync(installKey(userId))) === device;
  if (matches) confirmed.set(userId, device);
  return matches;
}

export async function checkInstall(userId: string, device: string): Promise<'ours' | 'copied' | 'unknown'> {
  if (confirmed.get(userId) === device) return 'ours';
  try {
    if (await matchesStored(userId, device)) return 'ours';
    if (createdHere.get(userId) !== device) return 'copied';
    await SecureStore.setItemAsync(installKey(userId), device, ON_THIS_PHONE_ONLY);
    return (await matchesStored(userId, device)) ? 'ours' : 'unknown';
  } catch (error) {
    devWarn('Saved sessions: could not confirm which install this is', error);
    return 'unknown';
  }
}

export async function forgetInstall(userId: string): Promise<void> {
  confirmed.delete(userId);
  createdHere.delete(userId);
  await SecureStore.deleteItemAsync(installKey(userId));
}
