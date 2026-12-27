import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';
import * as Notifications from 'expo-notifications';

import { storage, storedText } from '@/lib/device-storage';
import { attempting } from '@/lib/effects';
import { NOTIFICATION_ENABLED_KEY, NOTIFICATION_PROMPT_SHOWN_KEY, reminderChannel } from '@/utils/notifications';

export const reminderPreference = storedText(NOTIFICATION_ENABLED_KEY).pipe(
  Effect.map((value) => {
    if (value === 'true') return true;
    if (value === 'false') return false;
    return null;
  }),
);

const listeners = new Set<() => void>();

export function subscribeToReminderPreference(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function tellListeners(): void {
  for (const listener of [...listeners]) listener();
}

export const remindersSet = (enabled: boolean) =>
  storage(() => AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, String(enabled))).pipe(Effect.map(tellListeners));

export type ReminderPermission = 'granted' | 'declined' | 'blocked';

export const notificationsAllowed = attempting(() => Notifications.getPermissionsAsync()).pipe(
  Effect.map(({ status }) => status === 'granted'),
);

const permissionAsked = Effect.gen(function* () {
  yield* reminderChannel;
  if (yield* notificationsAllowed) return true;
  const { status } = yield* attempting(() => Notifications.requestPermissionsAsync());
  return status === 'granted';
});

export const reminderPermission = Effect.gen(function* (): Effect.fn.Return<ReminderPermission, Error> {
  if (yield* storedText(NOTIFICATION_PROMPT_SHOWN_KEY)) {
    return (yield* notificationsAllowed) ? 'granted' : 'blocked';
  }
  const isGranted = yield* permissionAsked;
  yield* storage(() => AsyncStorage.setItem(NOTIFICATION_PROMPT_SHOWN_KEY, 'true'));
  if (isGranted) tellListeners();
  return isGranted ? 'granted' : 'declined';
});

export type RemindersPolicy = 'on' | 'off' | 'unknown';

export function resolveRemindersPolicy(
  preference: boolean | null,
  isSubscribed: boolean | null,
): RemindersPolicy {
  if (preference === false) return 'off';
  if (isSubscribed === null) return 'unknown';
  return isSubscribed ? 'on' : 'off';
}
