import * as Effect from 'effect/Effect';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

export function useForegroundRefresh(enabled: boolean, refreshed: Effect.Effect<void>): void {
  const refreshedRef = useRef(refreshed);
  refreshedRef.current = refreshed;
  useEffect(() => {
    if (!enabled) return;
    let previous: string | null | undefined = AppState.currentState;
    const subscription = AppState.addEventListener('change', (state) => {
      const wasActive = previous === 'active';
      previous = state;
      if (state !== 'active' || wasActive) return;
      Effect.runFork(refreshedRef.current);
    });
    return () => subscription.remove();
  }, [enabled]);
}
