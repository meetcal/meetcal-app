import * as Haptics from 'expo-haptics';

import { tryQuietly } from '@/lib/effects';

function play(haptic: () => Promise<void>): void {
  if (process.env.EXPO_OS !== 'ios') return;
  tryQuietly(haptic);
}

export function lightImpact(): void {
  play(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));
}

export function successNotification(): void {
  play(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
}

export function errorNotification(): void {
  play(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error));
}
