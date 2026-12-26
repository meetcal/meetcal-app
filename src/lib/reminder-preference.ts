import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import {
  ensureReminderChannel,
  NOTIFICATION_ENABLED_KEY,
  NOTIFICATION_PROMPT_SHOWN_KEY,
} from '@/utils/notifications';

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

export type ReminderPermission = 'granted' | 'declined' | 'blocked';

export async function isPermissionGranted(): Promise<boolean> {
  return (await Notifications.getPermissionsAsync()).status === 'granted';
}

async function askForPermission(): Promise<boolean> {
  await ensureReminderChannel();
  if (await isPermissionGranted()) return true;
  return (await Notifications.requestPermissionsAsync()).status === 'granted';
}

export async function requestReminderPermission(): Promise<ReminderPermission> {
  if (await AsyncStorage.getItem(NOTIFICATION_PROMPT_SHOWN_KEY)) {
    return (await isPermissionGranted()) ? 'granted' : 'blocked';
  }
  const granted = await askForPermission();
  await AsyncStorage.setItem(NOTIFICATION_PROMPT_SHOWN_KEY, 'true');
  if (granted) for (const listener of [...listeners]) listener();
  return granted ? 'granted' : 'declined';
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
