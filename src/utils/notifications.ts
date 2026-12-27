import * as Effect from 'effect/Effect';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { Platform } from 'react-native';

import { createSessionDetailsDeepLink } from '@/utils/deepLinks';
import { type Flights, joined } from '@/lib/data/flights';
import { logged } from '@/lib/device-storage';
import { attempting } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';
import { devLog } from '@/lib/logger';
import { Palette } from '@/constants/Palette';

export const NOTIFICATION_ENABLED_KEY = '@notification_enabled';

export const NOTIFICATION_PROMPT_SHOWN_KEY = 'hasCheckedNotifications';

export const ANDROID_NOTIFICATION_CHANNEL_ID = 'default';

const ANDROID_NOTIFICATION_CHANNEL_NAME = 'Session reminders';

let isReminderChannelReady = false;

const channelFlights: Flights<void, never> = new Map();

const reminderChannelCreated = attempting(() =>
  Notifications.setNotificationChannelAsync(ANDROID_NOTIFICATION_CHANNEL_ID, {
    name: ANDROID_NOTIFICATION_CHANNEL_NAME,
    importance: AndroidImportance.MAX,
    vibrationPattern: [0, 250, 250, 250],
    lightColor: Palette.reminderNotificationLight,
  }),
).pipe(
  Effect.map(() => {
    isReminderChannelReady = true;
  }),
  Effect.catch(logged('Notifications: could not create the reminders channel')),
);

export const reminderChannel: Effect.Effect<void> = Effect.suspend(() =>
  Platform.OS !== 'android' || isReminderChannelReady
    ? Effect.void
    : joined(channelFlights, ANDROID_NOTIFICATION_CHANNEL_ID, reminderChannelCreated),
);

export function resetReminderChannelForTests(): void {
  isReminderChannelReady = false;
}

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

Effect.runFork(reminderChannel);

type SessionNotificationData = {
  id?: string;
  meet?: string;
  sessionNumber?: string | number;
  platform?: string;
  weightClass?: string;
  startTime?: string;
  weighInTime?: string;
  date?: string;
};

export const notificationScheduled = Effect.fnUntraced(function* (
  title: string,
  body: string,
  trigger: Date,
  identifier?: string,
  session?: SessionNotificationData,
  extraData?: Record<string, unknown>,
) {
  const fireAtMs = trigger.getTime();
  if (!Number.isFinite(fireAtMs) || fireAtMs <= Date.now()) {
    devLog('Notifications: trigger time is in the past or invalid. Not scheduling.', fireAtMs);
    return undefined;
  }

  yield* reminderChannel;

  return yield* attempting(() =>
    Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        sound: true,
        priority: Notifications.AndroidNotificationPriority.HIGH,
        data: {
          ...extraData,
          identifier,
          url: session ? createSessionDetailsDeepLink(session) : undefined,
        },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: fireAtMs,
        channelId: ANDROID_NOTIFICATION_CHANNEL_ID,
      },
      identifier,
    }),
  );
});

export const notificationCancelled = (identifier: string) =>
  attempting(() => Notifications.cancelScheduledNotificationAsync(identifier));

export interface ScheduledNotificationSummary {
  identifier: string;
  data: Record<string, unknown>;
}

export const scheduledNotifications = attempting(() => Notifications.getAllScheduledNotificationsAsync()).pipe(
  Effect.map((requests) =>
    requests.map((request): ScheduledNotificationSummary => {
      const data: unknown = request.content?.data;
      return { identifier: request.identifier, data: isRecord(data) ? data : {} };
    }),
  ),
);
