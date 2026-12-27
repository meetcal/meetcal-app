import * as Effect from 'effect/Effect';
import * as Haptics from 'expo-haptics';

import { attempting } from '@/lib/effects';

function play(haptic: () => Promise<void>): void {
  if (process.env.EXPO_OS !== 'ios') return;
  Effect.runFork(attempting(haptic).pipe(Effect.ignore));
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
