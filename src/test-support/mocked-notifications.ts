import * as Effect from 'effect/Effect';

import { attempting } from '@/lib/effects';
import type { notificationScheduled, ScheduledNotificationSummary } from '@/utils/notifications';

type Asked = Parameters<typeof notificationScheduled>;

export const mockReminderChannel = jest.fn<Promise<void>, []>(async () => undefined);
export const mockScheduleNotification = jest.fn<Promise<string | undefined>, Asked>(async () => 'notification-id');
export const mockCancelNotification = jest.fn<Promise<void>, [string]>(async () => undefined);
export const mockListScheduled = jest.fn<Promise<ScheduledNotificationSummary[]>, []>(async () => []);

export const mockedNotifications = {
  NOTIFICATION_ENABLED_KEY: 'notificationsEnabled',
  NOTIFICATION_PROMPT_SHOWN_KEY: 'notificationPromptShown',
  reminderChannel: Effect.promise(() => mockReminderChannel()),
  notificationScheduled: (...asked: Asked) => attempting(() => mockScheduleNotification(...asked)),
  notificationCancelled: (identifier: string) => attempting(() => mockCancelNotification(identifier)),
  scheduledNotifications: attempting(() => mockListScheduled()),
};
