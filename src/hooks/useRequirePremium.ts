import { useRouter } from "expo-router";
import { useCallback } from "react";

import { showToast } from "@/lib/toast";
import { useSubscription } from "@/contexts/SubscriptionContext";
import {
  CALENDAR_EXPORT_IS_PREMIUM,
  premiumActionFor,
  resolvePremiumAccess,
  type PremiumAccess,
} from "@/lib/premium-access";
import { useAuthGuard } from "@/hooks/useAuthGuard";
import { useIsOffline } from "@/hooks/useIsOffline";
import type { AuthGuardOptions } from "@/utils/authGuard";

export interface RequirePremiumOptions extends AuthGuardOptions {
  returnPath: string;
}

export function useRequirePremium() {
  const { requireAuth } = useAuthGuard();
  const { isSubscribed, isLoading } = useSubscription();
  const { isOffline } = useIsOffline();
  const router = useRouter();
  const access: PremiumAccess = resolvePremiumAccess({
    isSubscribed,
    isLoading: Boolean(isLoading),
  });

  const requirePremium = useCallback(
    (options: RequirePremiumOptions): boolean => {
      if (!requireAuth(options)) return false;

      const action = premiumActionFor(access, isOffline);
      if (action.kind === "proceed") return true;
      if (action.kind === "paywall") {
        router.push({
          pathname: "/shared-screens/paywall",
          params: { from: options.returnPath, feature: options.feature },
        });
        return false;
      }
      showToast(action.toast);
      return false;
    },
    [access, isOffline, requireAuth, router],
  );

  const requireCalendarExport = useCallback(
    (returnPath: string): boolean => {
      if (!CALENDAR_EXPORT_IS_PREMIUM) return true;
      return requirePremium({
        feature: "add-to-calendar",
        message: "Sign in to add sessions to your calendar.",
        returnPath,
      });
    },
    [requirePremium],
  );

  return { requirePremium, requireCalendarExport, requireAuth, access };
}
