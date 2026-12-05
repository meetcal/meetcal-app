import * as Notifications from 'expo-notifications';
import { Alert, Linking, Platform } from 'react-native';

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

export async function readExactAlarmStatus(): Promise<ExactAlarmStatus> {
  if (!remindersNeedExactAlarms()) return 'not-needed';
  try {
    const response: unknown = await Notifications.getExactAlarmPermissionsAsync();
    if (typeof response !== 'object' || response === null) return 'unknown';
    const granted = 'granted' in response ? response.granted : undefined;
    if (typeof granted !== 'boolean') return 'unknown';
    return granted ? 'granted' : 'denied';
  } catch (error) {
    console.warn('Exact alarms: could not read the permission', error);
    return 'unknown';
  }
}

export function exactAlarmsFromStatus(status: ExactAlarmStatus): boolean | null {
  if (status === 'granted') return true;
  if (status === 'denied') return false;
  return null;
}

export function openExactAlarmSettings(): void {
  const openAppInfo = (error: unknown) => {
    console.warn('Exact alarms: could not open Alarms & reminders; opening App info', error);
    return Linking.openSettings().catch(() => undefined);
  };
  void Notifications.requestExactAlarmPermissionsAsync().catch(openAppInfo);
}

export async function offerExactAlarmSettingsIfDenied(): Promise<void> {
  if ((await readExactAlarmStatus()) !== 'denied') return;
  Alert.alert(
    'Get reminders on time',
    'Android may deliver session reminders late unless MeetCal is allowed to set alarms and reminders. Turn on MeetCal under Alarms & reminders.',
    [
      { text: 'Not now', style: 'cancel' },
      { text: 'Open Settings', onPress: () => openExactAlarmSettings() },
    ],
  );
}
