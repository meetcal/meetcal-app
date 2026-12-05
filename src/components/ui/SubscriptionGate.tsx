import { EmptyState } from "@/components/ui/EmptyState";
import { FallbackHeader } from "@/components/ui/FallbackHeader";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { ThemedView } from "@/components/ui/ThemedView";
import { useSubscription } from "@/contexts/SubscriptionContext";
import { useAppColors } from "@/hooks/useAppColors";
import React from "react";
import { ActivityIndicator, StyleSheet } from "react-native";
import PaywallScreen from "@/app/shared-screens/paywall";
import { isMaestroE2E } from "@/lib/e2e";
import { resolvePremiumAccess } from "@/lib/premium-access";
import { useLocalSearchParams, usePathname } from "expo-router";

interface SubscriptionGateProps {
  children: React.ReactNode;
  from?: string;
  feature?: string;
}

export function featureNameFromPathname(pathname: string): string {
  const [path = ""] = pathname.split("?");
  const segments = path.split("/").filter(Boolean);
  return segments[segments.length - 1] || "subscription";
}

type RouteParams = Record<string, string | string[] | undefined>;

export function gateOrigin(pathname: string, params: RouteParams): string {
  const query = Object.entries(params)
    .flatMap(([key, value]) =>
      (Array.isArray(value) ? value : [value])
        .filter((item): item is string => typeof item === "string")
        .map((item) => `${encodeURIComponent(key)}=${encodeURIComponent(item)}`),
    )
    .join("&");
  return query ? `${pathname}?${query}` : pathname;
}

export function SubscriptionGate({
  children,
  from: fromProp,
  feature: featureProp,
}: SubscriptionGateProps) {
  const colors = useAppColors();
  const {
    isSubscribed,
    isLoading: isSubscriptionLoading,
    recheckSubscription,
  } = useSubscription();
  const pathname = usePathname();
  const params: RouteParams = useLocalSearchParams();
  const from = fromProp ?? gateOrigin(pathname, params);

  if (isMaestroE2E()) {
    return <>{children}</>;
  }

  const access = resolvePremiumAccess({
    isSubscribed,
    isLoading: Boolean(isSubscriptionLoading),
  });

  if (access === "checking") {
    return (
      <ThemedView
        style={[
          styles.container,
          {
            backgroundColor: colors.background,
            justifyContent: "center",
            alignItems: "center",
          },
        ]}
      >
        <FallbackHeader />
        <ActivityIndicator size="large" color={colors.link} />
      </ThemedView>
    );
  }

  if (access === "unknown") {
    return (
      <ThemedView
        style={[styles.container, { backgroundColor: colors.background }]}
      >
        <FallbackHeader />
        <EmptyState
          icon={<IconSymbol name="wifi.slash" size={40} color={colors.secondaryText} />}
          title="Can't confirm your subscription"
          message="Connect to the internet so MeetCal can check your subscription, then try again."
          actionLabel="Try Again"
          onActionPress={recheckSubscription}
        />
      </ThemedView>
    );
  }

  if (access === "denied") {
    return (
      <PaywallScreen
        from={from}
        feature={featureProp ?? featureNameFromPathname(from)}
        inline
      />
    );
  }

  return <>{children}</>;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
