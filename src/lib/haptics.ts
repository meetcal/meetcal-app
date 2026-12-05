import * as Haptics from 'expo-haptics';

function hapticsEnabled(): boolean {
  return process.env.EXPO_OS === 'ios';
}

function ignoreHapticFailure(): void {
}

export function lightImpact(): void {
  if (!hapticsEnabled()) return;
  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(
    ignoreHapticFailure,
  );
}

export function successNotification(): void {
  if (!hapticsEnabled()) return;
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
    ignoreHapticFailure,
  );
}

export function errorNotification(): void {
  if (!hapticsEnabled()) return;
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
    ignoreHapticFailure,
  );
}
