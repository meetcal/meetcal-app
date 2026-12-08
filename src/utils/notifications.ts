import { isRecord } from '@/lib/is-record';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { Platform } from 'react-native';

import { createSessionDetailsDeepLink } from '@/utils/deepLinks';
import { devLog } from '@/lib/logger';
import { Palette } from '@/constants/Palette';

export const NOTIFICATION_ENABLED_KEY = '@notification_enabled';

export const NOTIFICATION_PROMPT_SHOWN_KEY = 'hasCheckedNotifications';

export const ANDROID_NOTIFICATION_CHANNEL_ID = 'default';

const ANDROID_NOTIFICATION_CHANNEL_NAME = 'Session reminders';

let reminderChannelReady: Promise<void> | null = null;

export function ensureReminderChannel(): Promise<void> {
  if (Platform.OS !== 'android') return Promise.resolve();
  reminderChannelReady ??= Notifications.setNotificationChannelAsync(
    ANDROID_NOTIFICATION_CHANNEL_ID,
    {
      name: ANDROID_NOTIFICATION_CHANNEL_NAME,
      importance: AndroidImportance.MAX,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: Palette.reminderNotificationLight,
    },
  ).then(
    () => undefined,
    (error: unknown) => {
      reminderChannelReady = null;
      console.error('Notifications: could not create the reminders channel', error);
    },
  );
  return reminderChannelReady;
}

export function resetReminderChannelForTests(): void {
  reminderChannelReady = null;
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

void ensureReminderChannel();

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

export async function scheduleNotification(
  title: string,
  body: string,
  trigger: Date,
  identifier?: string,
  session?: SessionNotificationData,
  extraData?: Record<string, unknown>,
): Promise<string | undefined> {
  const fireAtMs = trigger.getTime();
  if (!Number.isFinite(fireAtMs) || fireAtMs <= Date.now()) {
    devLog('scheduleNotification: trigger time is in the past or invalid. Not scheduling.', fireAtMs);
    return undefined;
  }

  await ensureReminderChannel();

  const notificationId = await Notifications.scheduleNotificationAsync({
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
  });

  return notificationId;
}

export async function cancelNotification(identifier: string) {
  try {
    await Notifications.cancelScheduledNotificationAsync(identifier);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    throw new Error(`cancelNotification failed: ${err.message}`, { cause: err });
  }
}

export interface ScheduledNotificationSummary {
  identifier: string;
  data: Record<string, unknown>;
}

export async function listScheduledNotifications(): Promise<ScheduledNotificationSummary[]> {
  const requests = await Notifications.getAllScheduledNotificationsAsync();
  return requests.map((request) => {
    const data: unknown = request.content?.data;
    return {
      identifier: request.identifier,
      data:
        isRecord(data)
          ? data
          : {},
    };
  });
}
