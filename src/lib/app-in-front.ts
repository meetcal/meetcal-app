import * as Effect from 'effect/Effect';
import { AppState } from 'react-native';

export const appInFront: Effect.Effect<void> = Effect.callback<void>((resume) => {
  if (AppState.currentState === 'active') {
    resume(Effect.void);
    return;
  }
  const subscription = AppState.addEventListener('change', (state) => {
    if (state !== 'active') return;
    subscription.remove();
    resume(Effect.void);
  });
  return Effect.sync(() => subscription.remove());
});
