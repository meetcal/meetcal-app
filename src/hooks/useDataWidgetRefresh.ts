import { useEffect, useEffectEvent } from 'react';
import { AppState } from 'react-native';

import { useSubscription } from '@/contexts/SubscriptionContext';
import { refreshDataWidgets } from '@/lib/data-widgets-refresh';
import { syncPremiumEntitlementHint } from '@/utils/dataWidgets';

export function useDataWidgetRefresh(): void {
  const { isSubscribed: answer, isLoading } = useSubscription();
  const isSubscribed = answer ?? (isLoading ? null : false);

  useEffect(() => {
    syncPremiumEntitlementHint(isSubscribed);
    void refreshDataWidgets(isSubscribed);
  }, [isSubscribed]);

  const onForeground = useEffectEvent(() => {
    void refreshDataWidgets(isSubscribed);
  });

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') onForeground();
    });
    return () => subscription.remove();
  }, []);
}
