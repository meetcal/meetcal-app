import { EmptyState } from "@/components/ui/EmptyState";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { useSubscription } from "@/contexts/SubscriptionContext";
import { useAppColors } from "@/hooks/useAppColors";
import React from "react";

export function SubscriptionUnknownNotice() {
  const colors = useAppColors();
  const { recheckSubscription } = useSubscription();
  return (
    <EmptyState
      icon={<IconSymbol name="wifi.slash" size={40} color={colors.secondaryText} />}
      title="Can't confirm your subscription"
      message="Connect to the internet so MeetCal can check your subscription, then try again."
      actionLabel="Try Again"
      onActionPress={recheckSubscription}
    />
  );
}
