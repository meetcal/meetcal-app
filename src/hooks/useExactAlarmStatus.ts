import * as Effect from 'effect/Effect';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { useLatestRun } from '@/hooks/useLatestRun';
import { type ExactAlarmStatus, exactAlarmStatus } from '@/lib/exact-alarms';

export function useExactAlarmStatus(): ExactAlarmStatus | null {
  const [status, setStatus] = useState<ExactAlarmStatus | null>(null);
  const { run, stop } = useLatestRun();

  useEffect(() => {
    const read = () => void run(exactAlarmStatus.pipe(Effect.map(setStatus)));
    read();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') read();
    });
    return () => {
      stop();
      subscription.remove();
    };
  }, [run, stop]);

  return status;
}
