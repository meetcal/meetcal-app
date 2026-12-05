import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

export function useForegroundRefresh(enabled: boolean, refresh: () => Promise<unknown>): void {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (!enabled) return;
    let previous: string | null | undefined = AppState.currentState;
    const subscription = AppState.addEventListener('change', (state) => {
      const wasActive = previous === 'active';
      previous = state;
      if (state !== 'active' || wasActive) return;
      void refreshRef.current().catch((error: unknown) => {
        console.error('Saved sessions: foreground refresh failed', error);
      });
    });
    return () => subscription.remove();
  }, [enabled]);
}
