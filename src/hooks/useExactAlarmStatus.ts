import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { type ExactAlarmStatus, readExactAlarmStatus } from '@/lib/exact-alarms';

export function useExactAlarmStatus(): ExactAlarmStatus | null {
  const [status, setStatus] = useState<ExactAlarmStatus | null>(null);

  useEffect(() => {
    let isCancelled = false;
    let latestRead = 0;
    const read = () => {
      latestRead += 1;
      const thisRead = latestRead;
      void readExactAlarmStatus().then((next) => {
        if (!isCancelled && thisRead === latestRead) setStatus(next);
      });
    };
    read();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') read();
    });
    return () => {
      isCancelled = true;
      subscription.remove();
    };
  }, []);

  return status;
}
