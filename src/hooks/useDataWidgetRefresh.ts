import * as Effect from 'effect/Effect';
import { useEffect, useEffectEvent } from 'react';
import { AppState } from 'react-native';

import { useSubscription } from '@/contexts/SubscriptionContext';
import { dataWidgetsRefreshed } from '@/lib/data-widgets-refresh';
import { syncPremiumEntitlementHint } from '@/utils/dataWidgets';

export function useDataWidgetRefresh(): void {
  const { isSubscribed: answer, isLoading } = useSubscription();
  const isSubscribed = answer ?? (isLoading ? null : false);

  useEffect(() => {
    syncPremiumEntitlementHint(isSubscribed);
    Effect.runFork(dataWidgetsRefreshed(isSubscribed));
  }, [isSubscribed]);

  const onForeground = useEffectEvent(() => {
    Effect.runFork(dataWidgetsRefreshed(isSubscribed));
  });

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') onForeground();
    });
    return () => subscription.remove();
  }, []);
}
