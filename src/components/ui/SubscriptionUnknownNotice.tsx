import { EmptyState } from "@/components/ui/EmptyState";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { useSubscription } from "@/contexts/SubscriptionContext";
import { useAppColors } from "@/hooks/useAppColors";
import { useIsOffline } from "@/hooks/useIsOffline";
import { SUBSCRIPTION_UNCHECKED_MESSAGE, SUBSCRIPTION_UNCHECKED_TITLE } from "@/lib/subscription-unchecked";
import React from "react";

export function SubscriptionUnknownNotice() {
  const colors = useAppColors();
  const { recheckSubscription } = useSubscription();
  const { isOffline } = useIsOffline();
  return (
    <EmptyState
      icon={<IconSymbol name={isOffline ? "wifi.slash" : "arrow.clockwise"} size={40} color={colors.secondaryText} />}
      title={SUBSCRIPTION_UNCHECKED_TITLE}
      message={isOffline ? "Connect to the internet so MeetCal can check your subscription, then try again." : SUBSCRIPTION_UNCHECKED_MESSAGE}
      actionLabel="Try Again"
      onActionPress={recheckSubscription}
    />
  );
}
