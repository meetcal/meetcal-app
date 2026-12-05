import AsyncStorage from '@react-native-async-storage/async-storage';
import { NOTIFICATION_ENABLED_KEY } from '@/utils/notifications';

export async function readReminderPreference(): Promise<boolean | null> {
  const value = await AsyncStorage.getItem(NOTIFICATION_ENABLED_KEY);
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

const listeners = new Set<() => void>();

export function subscribeToReminderPreference(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function setRemindersEnabled(enabled: boolean): Promise<void> {
  await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, String(enabled));
  for (const listener of [...listeners]) listener();
}

export type RemindersPolicy = 'on' | 'off' | 'unknown';

export function resolveRemindersPolicy(
  preference: boolean | null,
  isSubscribed: boolean | null,
): RemindersPolicy {
  if (preference === false) return 'off';
  if (isSubscribed === null) return 'unknown';
  return isSubscribed ? 'on' : 'off';
}
