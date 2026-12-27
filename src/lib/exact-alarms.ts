import * as Effect from 'effect/Effect';
import * as Notifications from 'expo-notifications';
import { Alert, Linking, Platform } from 'react-native';

import { logged, loggedAs } from '@/lib/device-storage';
import { attempting } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';

const EXACT_ALARM_PERMISSION_API_LEVEL = 31;

export type ExactAlarmStatus = 'not-needed' | 'granted' | 'denied' | 'unknown';

function apiLevel(os: string, version: string | number): number | null {
  if (os !== 'android') return null;
  const level = Number(version);
  return Number.isFinite(level) ? level : null;
}

export function remindersNeedExactAlarms(
  os: string = Platform.OS,
  version: string | number = Platform.Version,
): boolean {
  const level = apiLevel(os, version);
  return level !== null && level >= EXACT_ALARM_PERMISSION_API_LEVEL;
}

function statusFromAnswer(response: unknown): ExactAlarmStatus {
  const granted = isRecord(response) ? response.granted : undefined;
  if (typeof granted !== 'boolean') return 'unknown';
  return granted ? 'granted' : 'denied';
}

export const exactAlarmStatus: Effect.Effect<ExactAlarmStatus> = Effect.suspend(() =>
  remindersNeedExactAlarms()
    ? attempting(() => Notifications.getExactAlarmPermissionsAsync()).pipe(
        Effect.map(statusFromAnswer),
        Effect.catch(loggedAs('unknown' as const, 'Exact alarms: could not read the permission', 'warn')),
      )
    : Effect.succeed('not-needed' as const),
);

export function exactAlarmsFromStatus(status: ExactAlarmStatus): boolean | null {
  if (status === 'granted') return true;
  if (status === 'denied') return false;
  return null;
}

const appInfoOpened = attempting(() => Linking.openSettings()).pipe(Effect.ignore);

export function openExactAlarmSettings(): void {
  Effect.runFork(
    attempting(() => Notifications.requestExactAlarmPermissionsAsync()).pipe(
      Effect.catch((failure) =>
        logged('Exact alarms: could not open Alarms & reminders; opening App info', 'warn')(failure).pipe(
          Effect.andThen(appInfoOpened),
        ),
      ),
    ),
  );
}

export const exactAlarmSettingsOffered = exactAlarmStatus.pipe(
  Effect.map((status) => {
    if (status !== 'denied') return;
    Alert.alert(
      'Get Reminders on Time',
      'Android may deliver session reminders late unless MeetCal is allowed to set alarms and reminders. Turn on MeetCal under Alarms & reminders.',
      [
        { text: 'Not Now', style: 'cancel' },
        { text: 'Open Settings', onPress: () => openExactAlarmSettings() },
      ],
    );
  }),
);
